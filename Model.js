// Pure helpers for the Cliamp panel. No QML imports, so this file is testable with Deno.

var MAX_ERROR_CHARS = 140
var SECONDS_PER_MINUTE = 60
var MINUTES_PER_HOUR = 60
// Rates within this many Hz are the same rate, covering integer rounding in the graph.
var RATE_MATCH_TOLERANCE_HZ = 1

function defaultStatus() {
  return {
    ok: false,
    state: "stopped",
    title: "",
    path: "",
    isStream: false,
    durationSec: 0,
    positionSec: 0,
    artist: "",
    album: "",
    volumeDb: 0,
    total: 0,
    index: -1,
    shuffle: false,
    repeat: "Off",
    visualizer: "",
    eqFlat: true,
    lastError: ""
  }
}

// Sample input, from a running instance:
// {"ok":true,"state":"playing","track":{"title":"probe441","path":"/tmp/probe441.flac"},
//  "position":16.87,"duration":600,"volume":-6.04,"total":1,"shuffle":false,"repeat":"Off",...}
// A radio entry adds "stream":true inside track. When no socket exists cliamp exits 1
// and prints a plain sentence instead of JSON.
function parseStatus(raw) {
  var out = defaultStatus()
  var text = String(raw || "").trim()
  if (text.length === 0) {
    out.lastError = "cliamp returned nothing"
    return out
  }

  var data = null
  try {
    data = JSON.parse(text)
  } catch (e) {
    out.lastError = elideError(text)
    return out
  }
  if (!data || typeof data !== "object") {
    out.lastError = elideError(text)
    return out
  }

  out.ok = data.ok === true
  if (!out.ok) {
    out.lastError = elideError(String(data.error || text))
    return out
  }

  out.state = String(data.state || "stopped")
  out.volumeDb = numberOr(data.volume, 0)
  out.total = numberOr(data.total, 0)
  out.index = numberOr(data.index, -1)
  out.shuffle = data.shuffle === true
  out.repeat = String(data.repeat || "Off")
  out.visualizer = String(data.visualizer || "")
  out.eqFlat = bandsAreFlat(data.eq_bands)

  out.durationSec = numberOr(data.duration, 0)
  out.positionSec = numberOr(data.position, 0)

  var track = data.track
  if (track && typeof track === "object") {
    out.title = String(track.title || "")
    out.path = String(track.path || "")
    out.artist = String(track.artist || "")
    out.album = String(track.album || "")
    out.isStream = track.stream === true
    if (out.durationSec <= 0) out.durationSec = numberOr(track.duration_secs, 0)
  }
  return out
}

// A ten band EQ with anything but zeros is DSP, so the samples are no longer the
// ones the file holds. The preset name is not consulted: cliamp reports "Custom"
// for an untouched EQ, so only the numbers are trustworthy.
function bandsAreFlat(bands) {
  if (!bands || bands.length === undefined) return true
  for (var i = 0; i < bands.length; i++) {
    if (numberOr(bands[i], 0) !== 0) return false
  }
  return true
}

function numberOr(value, fallback) {
  var n = Number(value)
  return isFinite(n) ? n : fallback
}

// Sample input: PipeWire node properties carrying node.rate as a period, "1/44100".
function rateFromNodeProps(props) {
  if (!props) return 0
  var raw = String(props["node.rate"] || "")
  var parts = raw.split("/")
  if (parts.length !== 2) return 0
  var rate = parseInt(parts[1], 10)
  return isFinite(rate) && rate > 0 ? rate : 0
}

// Sample input, one line of `pactl list short sinks`, tab separated:
// 55\talsa_output.pci-0000_00_1f.3.analog-stereo\tPipeWire\ts32le 2ch 44100Hz\tRUNNING
function sinkRateFromPactl(raw) {
  var line = String(raw || "")
  var fields = line.split("\t")
  if (fields.length < 4) return 0
  var pieces = fields[3].split(" ")
  for (var i = 0; i < pieces.length; i++) {
    var piece = pieces[i]
    if (piece.slice(-2) !== "Hz") continue
    var rate = parseInt(piece.slice(0, -2), 10)
    if (isFinite(rate) && rate > 0) return rate
  }
  return 0
}

// Sample input, one line per sink from `omarchy-audio-sink-availability`:
// alsa_output.pci-0000_00_1f.3.analog-stereo\t1
// Same contract the stock audio panel parses, so an unplugged output is filtered
// out of the device list here exactly as it is there.
function parseSinkAvailability(raw) {
  var next = {}
  var lines = String(raw || "").split("\n")
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim()
    if (!line) continue
    var parts = line.split("\t")
    if (parts.length >= 2) next[parts[0]] = parts[1] !== "0"
  }
  return next
}

// Sample input, the path cliamp reports for a Jellyfin track:
// http://host:8096/Items/<itemId>/Download?ApiKey=KEY&api_key=KEY
// or, from a playlist of direct stream URLs:
// http://host:8096/Audio/<itemId>/stream?static=true&api_key=KEY
// The same key authorises the item's Primary image, which for a track is its album's
// cover. Only the key is carried over, so nothing else in the path reaches the request.
function jellyfinArtUrlFromPath(path, size) {
  var text = String(path || "")
  var match = /^(https?:\/\/[^\/?#]+(?:\/[^?#]*?)?)\/(?:Items\/([0-9A-Za-z-]+)\/Download|Audio\/([0-9A-Za-z-]+)\/(?:stream(?:\.[0-9A-Za-z]+)?|universal))\?(.*)$/.exec(text)
  if (!match) return ""
  var key = ""
  var itemId = match[2] || match[3]
  var parts = match[4].split("&")
  for (var i = 0; i < parts.length; i++) {
    var eq = parts[i].indexOf("=")
    if (eq < 0) continue
    var name = parts[i].slice(0, eq).toLowerCase()
    if (name === "api_key" || name === "apikey") { key = parts[i].slice(eq + 1); break }
  }
  if (key.length === 0) return ""
  return match[1] + "/Items/" + itemId + "/Images/Primary?maxHeight=" + (size > 0 ? size : 300) + "&api_key=" + key
}

// Sample input: tidal://track/1234567. The cover needs a lookup, done by the helper.
function tidalTrackId(path) {
  var match = /^tidal:\/\/track\/([0-9]+)$/.exec(String(path || ""))
  return match ? match[1] : ""
}

// The scheme and host of a URL, so a derived cover can be held to the stream's origin.
function urlOrigin(url) {
  var match = /^(https?:\/\/[^\/?#]+)/i.exec(String(url || ""))
  return match ? match[1].toLowerCase() : ""
}

// Sample input, the path cliamp reports for a Navidrome track:
// https://host/rest/stream?c=cliamp&f=json&format=raw&id=XXX&s=SALT&t=TOKEN&u=USER&v=1.0.0
// The same salted token already authorises cover art, so the panel can show artwork
// without ever being told a password. cliamp publishes no art of its own.
function coverArtUrlFromStreamPath(path, size) {
  var text = String(path || "")
  var cut = text.indexOf("?")
  if (cut < 0) return ""
  var base = text.slice(0, cut)
  if (base.indexOf("https://") !== 0) return ""
  var marker = "/rest/stream"
  if (base.slice(-marker.length) !== marker) return ""

  var keep = ["id", "u", "t", "s", "c", "v"]
  var parts = text.slice(cut + 1).split("&")
  var out = []
  for (var i = 0; i < parts.length; i++) {
    var eq = parts[i].indexOf("=")
    if (eq < 0) continue
    var key = parts[i].slice(0, eq)
    for (var j = 0; j < keep.length; j++) {
      if (key === keep[j]) { out.push(parts[i]); break }
    }
  }
  if (out.length === 0) return ""
  out.push("size=" + (size > 0 ? size : 300))
  return base.slice(0, base.length - marker.length) + "/rest/getCoverArt?" + out.join("&")
}

// cliamp asks Navidrome for format=raw, so its absence on a Subsonic stream means
// the server re-encoded the file before sending it.
function transcodedFromPath(path) {
  var text = String(path || "")
  if (text.indexOf("/rest/stream") < 0) return false
  return text.indexOf("format=raw") < 0
}

// Sample input, PipeWire props on a bluez sink:
// api.bluez5.codec = "sbc_xq", api.bluez5.profile = "a2dp-sink"
// Returns a display name only for a lossy A2DP link, and "" for anything wired.
function bluetoothCodecLabel(props) {
  if (!props) return ""
  var codec = String(props["api.bluez5.codec"] || "")
  if (codec.length === 0) return ""
  var names = {
    sbc: "SBC",
    sbc_xq: "SBC-XQ",
    aac: "AAC",
    aptx: "aptX",
    aptx_hd: "aptX HD",
    ldac: "LDAC",
    opus_05: "Opus"
  }
  return names[codec] || codec.toUpperCase()
}

// Sample input from `cliamp playlist list`, two leading spaces and a right hand count:
//     Recently Played  8 tracks
// A playlist saved from the Navidrome browser keeps the resolved stream URLs, which is
// what lets a headless daemon play a library it cannot otherwise browse.
function parsePlaylists(raw) {
  var out = []
  var lines = String(raw || "").split("\n")
  for (var i = 0; i < lines.length; i++) {
    var line = trim(lines[i])
    if (line.length === 0) continue

    var suffix = ""
    if (endsWith(line, " tracks")) suffix = " tracks"
    else if (endsWith(line, " track")) suffix = " track"
    else continue

    var head = line.slice(0, line.length - suffix.length)
    var cut = head.length
    while (cut > 0 && head.charAt(cut - 1) >= "0" && head.charAt(cut - 1) <= "9") cut--
    var count = parseInt(head.slice(cut), 10)
    var name = trim(head.slice(0, cut))
    if (name.length === 0 || !isFinite(count)) continue
    out.push({ name: name, count: count })
  }
  return out
}

// Sample input, what `omarchy bar set` stores without --json: the string "true", not a boolean.
function asBool(value, fallback) {
  if (value === true || value === false) return value
  if (value === "true") return true
  if (value === "false") return false
  return fallback
}

// The exact answer cliamp gives for a track it found no lyrics for, measured on the box.
var NO_LYRICS_ERROR = "no lyrics found"

// Sample input: {"ok":true,"state":"playing",..} {"ok":true,"lyrics":[..]} {"ok":true,"history":[..]} {"ok":true}
// Only a status carries state; parsing an ack as one blanks the track.
function messageKind(raw) {
  var text = String(raw || "").trim()
  if (text.length === 0) return "none"
  var data = null
  try {
    data = JSON.parse(text)
  } catch (e) {
    return "ack"
  }
  if (!data || typeof data !== "object") return "ack"
  if (data.lyrics !== undefined) return "lyrics"
  // Matched whole: a command error that merely names a file cannot be swallowed as this.
  if (data.ok === false && String(data.error || "") === NO_LYRICS_ERROR) return "lyrics"
  if (data.history !== undefined) return "history"
  if (data.state !== undefined) return "status"
  return "ack"
}

// ---- cliamp 2.x socket protocol ----
//
// cliamp 2.x rejects every v1 command with invalid_version, so status, lyrics and the
// transport verbs all have to be re-spoken. Measured on 2.4.1, by capturing what
// `cliamp remote` itself writes:
//   {"version":2,"method":"runtime.status"}                       -> {"snapshot":{..}}
//   {"version":2,"method":"operation.submit","operation":"next","params":{}}
//                                                                 -> {"job":{"state":"queued",..}}
//   {"version":2,"method":"job.get","job_id":"<id>"}             -> {"job":{"state":"succeeded","result":{..}}}

// A v1 payload, the strings the panel already sends, as the v2 request for it.
function v2Request(payload) {
  var data = null
  try {
    data = JSON.parse(String(payload || ""))
  } catch (e) {
    return ""
  }
  if (!data || typeof data.cmd !== "string") return ""
  if (data.cmd === "status") return JSON.stringify({ version: 2, method: "runtime.status" })
  var params = {}
  for (var key in data) if (key !== "cmd") params[key] = data[key]
  return JSON.stringify({ version: 2, method: "operation.submit", operation: data.cmd, params: params })
}

function v2JobRequest(jobId) {
  return JSON.stringify({ version: 2, method: "job.get", job_id: String(jobId || "") })
}

function v2ErrorText(error) {
  if (!error) return ""
  if (typeof error === "string") return error
  return String(error.detail || error.message || error.code || "")
}

// A v2 reply as { kind, text, jobId }, where text is the v1 shaped JSON the existing
// parsers read. kind is "upgrade" when a v1 command was refused for its version, and
// "pending" for a job still queued or running. null means the line is not v2 at all.
function fromV2(raw) {
  var data = null
  try {
    data = JSON.parse(String(raw || "").trim())
  } catch (e) {
    return null
  }
  if (!data || typeof data !== "object" || data.version !== 2) return null

  if (data.ok === false) {
    var code = data.error && data.error.code
    if (code === "invalid_version") return { kind: "upgrade", text: "", jobId: "" }
    return { kind: "ack", text: JSON.stringify({ ok: false, error: v2ErrorText(data.error) }), jobId: "" }
  }

  var job = data.job
  if (job && typeof job === "object") {
    var state = String(job.state || "")
    var operation = String(job.operation || "")
    if (state === "queued" || state === "running")
      return { kind: "pending", text: operation, jobId: String(job.id || "") }
    var failed = state !== "succeeded"
    if (operation === "lyrics") {
      var result = job.result || {}
      var lines = result.lyrics && result.lyrics.length !== undefined ? result.lyrics : []
      return {
        kind: "lyrics",
        text: JSON.stringify(failed ? { ok: false, error: v2ErrorText(job.error) } : { ok: true, lyrics: lines }),
        jobId: ""
      }
    }
    return { kind: "ack", text: JSON.stringify(failed ? { ok: false, error: v2ErrorText(job.error) } : { ok: true }), jobId: "" }
  }

  // A snapshot uses the v1 status field names. Unity volume and the first index are
  // omitted rather than sent as zero, and the v1 defaults already read them that way.
  if (data.snapshot && typeof data.snapshot === "object") {
    var status = {}
    for (var k in data.snapshot) status[k] = data.snapshot[k]
    status.ok = true
    return { kind: "status", text: JSON.stringify(status), jobId: "" }
  }
  return { kind: "ack", text: JSON.stringify({ ok: true }), jobId: "" }
}

// ---- cliamp 3.x socket protocol ----
//
// cliamp 3 drops jobs from the socket: every method, long ones included, answers in
// place. Measured on 3.0.2:
//   {"version":3,"id":"state.get","method":"state.get"}
//       -> {"version":3,"id":"state.get","ok":true,"result":{"player":{..},"track":{..},..}}
//   {"version":3,"id":"player.next","method":"player.next"}
//       -> {"version":3,"id":"player.next","ok":true,"result":{"state":{..}}}
//   errors -> {"version":3,"id":..,"ok":false,"error":{"code":"conflict","message":".."}}
// Replies carry no method, so the method itself is sent as the id and routes the reply.

var V3_METHODS = {
  status: "state.get",
  toggle: "player.toggle",
  next: "player.next",
  prev: "player.prev",
  seek: "player.seek",
  lyrics: "lyrics.get",
  load: "queue.load"
}

// A v1 payload, the strings the panel already sends, as the v3 request for it.
function v3Request(payload) {
  var data = null
  try {
    data = JSON.parse(String(payload || ""))
  } catch (e) {
    return ""
  }
  if (!data || typeof data.cmd !== "string") return ""
  var method = V3_METHODS[data.cmd]
  if (!method) return ""
  var request = { version: 3, id: method, method: method }
  if (data.cmd === "seek") request.params = { delta: numberOr(data.value, 0) }
  else if (data.cmd === "load") request.params = { playlist: String(data.playlist || "") }
  return JSON.stringify(request)
}

function capitalized(value) {
  var text = String(value || "")
  return text.length === 0 ? "" : text.charAt(0).toUpperCase() + text.slice(1)
}

// The v3 state, nested by player, queue and settings, in the flat v1 status shape.
function v3StatusText(state) {
  var player = state.player || {}
  var queue = state.queue || {}
  var settings = state.settings || {}
  var eq = settings.eq || {}
  var status = {
    ok: true,
    state: String(player.state || "stopped"),
    position: numberOr(player.position, 0),
    duration: numberOr(player.duration, 0),
    volume: numberOr(settings.volume, 0),
    total: numberOr(queue.length, 0),
    index: numberOr(queue.index, -1),
    shuffle: queue.shuffle === true,
    // v3 says off, all, one; the panel compares against Off and One.
    repeat: capitalized(queue.repeat) || "Off",
    visualizer: String(settings.visualizer || ""),
    eq_bands: eq.bands || []
  }
  var track = state.track
  if (track && typeof track === "object") {
    status.track = {
      title: track.title,
      path: track.path,
      artist: track.artist,
      album: track.album,
      stream: track.stream === true,
      duration_secs: track.duration
    }
  }
  return JSON.stringify(status)
}

// A v3 reply as { kind, text, jobId }, in the shape fromV2 returns, so the router reads
// both alike. null means the line is not v3 at all.
function fromV3(raw) {
  var data = null
  try {
    data = JSON.parse(String(raw || "").trim())
  } catch (e) {
    return null
  }
  if (!data || typeof data !== "object" || data.version !== 3) return null
  var id = String(data.id || "")

  if (data.ok === false) {
    var code = data.error && data.error.code
    if (code === "invalid_version") return { kind: "upgrade", text: "", jobId: "" }
    var failure = JSON.stringify({ ok: false, error: v2ErrorText(data.error) })
    return { kind: id === "lyrics.get" ? "lyrics" : "ack", text: failure, jobId: "" }
  }

  var result = data.result || {}
  if (id === "state.get") return { kind: "status", text: v3StatusText(result), jobId: "" }
  if (id === "lyrics.get") {
    var lines = result.lines && result.lines.length !== undefined ? result.lines : []
    return { kind: "lyrics", text: JSON.stringify({ ok: true, lyrics: lines }), jobId: "" }
  }
  // A command answers with the state it left behind, which is as good as a poll.
  if (result.state && typeof result.state === "object")
    return { kind: "status", text: v3StatusText(result.state), jobId: "" }
  return { kind: "ack", text: JSON.stringify({ ok: true }), jobId: "" }
}

// Sample input, a command reply that failed: {"ok":false,"error":"playlist not found"}
function ackError(raw) {
  var data = null
  try {
    data = JSON.parse(String(raw || "").trim())
  } catch (e) {
    return ""
  }
  if (!data || typeof data !== "object" || data.ok !== false) return ""
  return String(data.error || "")
}

// Sample input, the reply to {"cmd":"lyrics"}, measured on the box:
// {"ok":true,"lyrics":[{"start":30.23,"text":"One more time"}]}
// A track with no lyrics answers {"ok":false,"error":"no lyrics found"} instead.
function parseLyrics(raw) {
  var out = []
  var text = String(raw || "").trim()
  if (text.length === 0) return out
  var data = null
  try {
    data = JSON.parse(text)
  } catch (e) {
    return out
  }
  if (!data || data.ok !== true || !data.lyrics || data.lyrics.length === undefined) return out
  for (var i = 0; i < data.lyrics.length; i++) {
    var line = data.lyrics[i]
    if (!line) continue
    var body = String(line.text || "")
    if (body.length === 0) continue
    out.push({ start: numberOr(line.start, 0), text: body })
  }
  return out
}

// Sample input, one integer of milliseconds from cliamp-output-latency: 167, or 0.
function latencyMs(raw) {
  var value = parseInt(String(raw || "").trim(), 10)
  return isFinite(value) && value > 0 ? value : 0
}

// The last line whose start has passed, scanned in order because the list is short.
function activeLyricIndex(lines, positionSec) {
  if (!lines || lines.length === undefined) return -1
  var at = numberOr(positionSec, 0)
  var found = -1
  for (var i = 0; i < lines.length; i++) {
    if (numberOr(lines[i].start, 0) > at) break
    found = i
  }
  return found
}

// cliamp only accepts these output rates, so a native rate outside the set cannot be
// played natively at all and must not be chased. 88.2 and 176.4 kHz are not in it.
var SUPPORTED_OUTPUT_RATES = [22050, 44100, 48000, 96000, 192000]

function isSupportedOutputRate(rate) {
  var value = numberOr(rate, 0)
  for (var i = 0; i < SUPPORTED_OUTPUT_RATES.length; i++) {
    if (SUPPORTED_OUTPUT_RATES[i] === value) return true
  }
  return false
}

// Sample input, one NDJSON frame from the bands command:
// {"ok":true,"visualizer":"Bars","bands":[0.93,0.81,...]}
function parseBands(raw) {
  var out = []
  var text = String(raw || "").trim()
  if (text.length === 0) return out
  var data = null
  try {
    data = JSON.parse(text)
  } catch (e) {
    return out
  }
  if (!data || data.ok !== true || !data.bands || data.bands.length === undefined) return out
  for (var i = 0; i < data.bands.length; i++) {
    var v = numberOr(data.bands[i], 0)
    out.push(v < 0 ? 0 : (v > 1 ? 1 : v))
  }
  return out
}

// Sample input, one JSON array from `cliamp-library albums` or `search`, mixing kinds:
// [{"kind":"album","id":"7tO..","name":"Discovery","artist":"Daft Punk","songCount":14},
//  {"kind":"song","id":"a9F..","name":"One More Time","artist":"Daft Punk","album":"Discovery","duration":320}]
// What a row can be. Anything else, an artist say, has nothing to play and reads as an album.
var RESULT_KINDS = ["album", "song", "playlist", "station"]

function parseResults(raw) {
  var out = []
  var text = String(raw || "").trim()
  if (text.length === 0) return out
  var data = null
  try {
    data = JSON.parse(text)
  } catch (e) {
    return out
  }
  if (!data || data.length === undefined) return out
  for (var i = 0; i < data.length; i++) {
    var a = data[i]
    if (!a || !a.id) continue
    var row = {
      kind: RESULT_KINDS.indexOf(a.kind) >= 0 ? a.kind : "album",
      id: String(a.id),
      name: String(a.name || ""),
      artist: String(a.artist || ""),
      album: String(a.album || ""),
      songCount: numberOr(a.songCount, 0),
      duration: numberOr(a.duration, 0)
    }
    // Rows from cliamp's provider API name where they came from; Subsonic rows do not.
    if (a.provider) {
      row.provider = String(a.provider)
      row.providerName = String(a.providerName || a.provider)
    }
    out.push(row)
  }
  return out
}

// Overwritten on every play, so it is plumbing rather than a playlist the user saved.
var SCRATCH_PLAYLIST = "cliampui"

// Saved playlists matched by name, as rows the same list can show.
function matchPlaylists(playlists, query) {
  var out = []
  var list = playlists && playlists.length !== undefined ? playlists : []
  var needle = trim(query).toLowerCase()
  for (var j = 0; j < list.length; j++) {
    var name = String(list[j] && list[j].name || "")
    if (name.length === 0) continue
    if (name === SCRATCH_PLAYLIST) continue
    if (needle.length > 0 && name.toLowerCase().indexOf(needle) === -1) continue
    out.push({
      kind: "playlist",
      id: name,
      name: name,
      artist: "",
      album: "",
      songCount: numberOr(list[j].count, 0),
      duration: 0
    })
  }
  return out
}

// ---- grouping the library by source ----

// A folder row. It plays nothing: activating it opens or closes its source.
var SOURCE_KIND = "source"

// Sample input, rows as parseResults and matchPlaylists build them, in list order:
//   [{kind:"playlist",name:"Favorites"}, {kind:"album",provider:"tidal",providerName:"Tidal",..}, ..]
// Rows without a provider (local playlists, Subsonic rows) stay at the top, ungrouped.
// The rest are gathered under one folder row per provider, in the order the providers
// first appear. A browse shows only the folders named in `expanded`; a search shows
// every folder open, as a heading that does not collapse, so a match is never hidden
// behind a click. With a single provider there is nothing to tell apart, so no folder.
function groupResults(rows, expanded, query) {
  var list = rows && rows.length !== undefined ? rows : []
  var open = expanded && typeof expanded === "object" ? expanded : {}
  var searching = trim(query).length > 0

  var out = []
  var order = []
  var groups = {}
  for (var i = 0; i < list.length; i++) {
    var row = list[i]
    if (!row) continue
    var key = String(row.provider || "")
    if (key.length === 0) { out.push(row); continue }
    if (!groups[key]) {
      groups[key] = { name: String(row.providerName || key), rows: [] }
      order.push(key)
    }
    groups[key].rows.push(row)
  }

  if (order.length === 1) return out.concat(groups[order[0]].rows)

  for (var j = 0; j < order.length; j++) {
    var source = order[j]
    var group = groups[source]
    var shown = searching || open[source] === true
    out.push({
      kind: SOURCE_KIND,
      id: source,
      source: source,
      name: group.name,
      artist: "",
      album: "",
      songCount: group.rows.length,
      duration: 0,
      expanded: shown,
      collapsible: !searching
    })
    if (!shown) continue
    for (var k = 0; k < group.rows.length; k++) {
      // Copied, so the flag never leaks into the rows a later regroup starts from.
      var child = {}
      for (var field in group.rows[k]) child[field] = group.rows[k][field]
      child.inGroup = true
      out.push(child)
    }
  }
  return out
}

function isSourceRow(row) {
  return !!(row && row.kind === SOURCE_KIND)
}

// What can be played, folded folders included, so the count does not change on a click.
function playableCount(rows) {
  var list = rows && rows.length !== undefined ? rows : []
  var count = 0
  for (var i = 0; i < list.length; i++) if (list[i] && list[i].kind !== SOURCE_KIND) count++
  return count
}

// A folder's state toggled, as a new object so a QML var property notices the change.
function toggledSource(expanded, source) {
  var next = {}
  var current = expanded && typeof expanded === "object" ? expanded : {}
  for (var key in current) next[key] = current[key]
  next[source] = !(current[source] === true)
  return next
}

function trim(text) {
  return String(text || "").replace(/^\s+/, "").replace(/\s+$/, "")
}

function endsWith(text, suffix) {
  return text.length >= suffix.length && text.slice(text.length - suffix.length) === suffix
}

function formatRate(hz) {
  var rounded = Math.round(hz / 1000 * 10) / 10
  return String(rounded) + " kHz"
}

// The three conditions from the spec. "bit-perfect" is only ever said when all hold.
function verdict(v) {
  var input = v || {}
  var codec = String(input.codec || "")
  var streamRate = numberOr(input.streamRate, 0)
  var sinkRate = numberOr(input.sinkRate, 0)

  if (input.transcoded === true) {
    return { ok: false, text: (codec ? codec + " · " : "") + "transcoded by server" }
  }

  // A2DP re-encodes with SBC or AAC, both lossy, so a Bluetooth sink can never be
  // bit-perfect at any sample rate. Saying only "resampled" here would let someone
  // match rates and believe they had got there.
  var link = String(input.lossyLink || "")
  if (link.length > 0) {
    var lead = streamRate > 0 ? formatRate(streamRate) + " · " : ""
    return { ok: false, text: lead + link + " · lossy" }
  }
  if (streamRate <= 0 || sinkRate <= 0) {
    return { ok: false, text: "" }
  }

  // cliamp always outputs one fixed rate and resamples anything else internally,
  // before PipeWire can see it, so the file's own rate is the only thing that proves
  // the decode stage was clean. Unknown means the claim cannot be made.
  var sourceRate = numberOr(input.sourceRate, 0)
  if (sourceRate > 0 && Math.abs(sourceRate - streamRate) > RATE_MATCH_TOLERANCE_HZ) {
    return {
      ok: false,
      text: formatRate(sourceRate).replace(" kHz", "") + " → " + formatRate(streamRate)
        + " · cliamp resampled"
    }
  }

  var prefix = (codec ? codec + " " : "") + formatRate(streamRate)
  if (Math.abs(streamRate - sinkRate) > RATE_MATCH_TOLERANCE_HZ) {
    // Written as an arrow so the whole verdict stays on one line in the panel.
    var text = formatRate(streamRate).replace(" kHz", "") + " → " + formatRate(sinkRate) + " · resampled"
    // A rate was forced and the sink took a different one: the 88.2 to 96 case on the
    // internal DAC, or AirPods on SBC-XQ which hold the link at 48 kHz. Only then is
    // the output the thing to blame, which the requested rate is what distinguishes
    // from an ordinary unforced mismatch.
    var requested = numberOr(input.requestedRate, 0)
    if (requested > 0 && Math.abs(requested - sinkRate) > RATE_MATCH_TOLERANCE_HZ) {
      text = formatRate(streamRate).replace(" kHz", "") + " → " + formatRate(sinkRate)
        + " · output has no " + formatRate(requested).replace(" kHz", "")
    }
    return { ok: false, text: text }
  }
  if (input.eqFlat === false) {
    return { ok: false, text: prefix + " · EQ applied" }
  }
  if (input.unityGain === false || input.playerUnity === false) {
    // Named only when it is known which gain moved, because the panel can correct one.
    var stage = input.playerUnity === false ? "cliamp volume"
      : input.playerUnity === true ? "output volume" : "volume"
    return { ok: false, text: prefix + " · " + stage + " applied" }
  }
  // The claim needs the source rate, the gain, the EQ and the transcode flag all read.
  if (sourceRate <= 0 || input.unityGain !== true || input.eqFlat !== true || input.transcoded !== false) {
    return { ok: false, text: prefix + " · no resampling after cliamp" }
  }
  return { ok: true, text: prefix + " · bit-perfect" }
}

// Quickshell reports MPRIS position and length as doubles in seconds, not microseconds.
function formatTime(seconds) {
  var value = Number(seconds)
  if (!isFinite(value) || value < 0) value = 0
  var total = Math.floor(value)
  var secs = total % SECONDS_PER_MINUTE
  var minutes = Math.floor(total / SECONDS_PER_MINUTE) % MINUTES_PER_HOUR
  var hours = Math.floor(total / (SECONDS_PER_MINUTE * MINUTES_PER_HOUR))
  var ss = secs < 10 ? "0" + secs : String(secs)
  if (hours > 0) {
    var mm = minutes < 10 ? "0" + minutes : String(minutes)
    return hours + ":" + mm + ":" + ss
  }
  return minutes + ":" + ss
}

function elideError(raw) {
  var text = String(raw || "").replace(/\s+/g, " ").trim()
  if (text.length <= MAX_ERROR_CHARS) return text
  return text.slice(0, MAX_ERROR_CHARS)
}

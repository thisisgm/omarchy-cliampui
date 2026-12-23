// Run with: deno run --allow-read tests/model.test.js
// Model.js has no exports, so it is evaluated here rather than imported.

const source = Deno.readTextFileSync(new URL("../Model.js", import.meta.url))
const Model = new Function(
  source + "; return { defaultStatus, parseStatus, rateFromNodeProps, sinkRateFromPactl, parseSinkAvailability, parsePlaylists, parseResults, matchPlaylists, messageKind, ackError, asBool, parseLyrics, activeLyricIndex, latencyMs, isSupportedOutputRate, parseBands, coverArtUrlFromStreamPath, jellyfinArtUrlFromPath, tidalTrackId, urlOrigin, v2Request, v2JobRequest, fromV2, v3Request, fromV3, groupResults, playableCount, toggledSource, isSourceRow, transcodedFromPath, bluetoothCodecLabel, verdict, formatTime, elideError, MAX_ERROR_CHARS }"
)()

let failures = 0

function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) {
    failures++
    console.log("FAIL " + name + "\n  expected " + JSON.stringify(expected) + "\n  got      " + JSON.stringify(actual))
  }
}

// Byte for byte what a running TUI printed on the box, radio queue included.
const radio = '{"ok":true,"state":"stopped","track":{"title":"Lofi Stream","path":"http://radio.cliamp.stream/lofi/stream","stream":true},"volume":-30,"total":11,"visualizer":"Bars","shuffle":false,"repeat":"Off","mono":false,"speed":1,"eq_preset":"Custom","eq_bands":[0,0,0,0,0,0,0,0,0,0]}'

const r = Model.parseStatus(radio)
check("radio parses", r.ok, true)
check("radio title", r.title, "Lofi Stream")
check("radio is a stream", r.isStream, true)
check("radio volume in dB", r.volumeDb, -30)
check("radio queue depth", r.total, 11)
check("radio repeat", r.repeat, "Off")

// Byte for byte from a daemon playing a local file, which carries position and duration.
const local = '{"ok":true,"state":"playing","track":{"title":"probe441","path":"/tmp/probe441.flac"},"position":16.873469387,"duration":600,"volume":-6.041199826559248,"total":1,"shuffle":false,"repeat":"Off","mono":false,"speed":1,"eq_preset":"Custom","eq_bands":[0,0,0,0,0,0,0,0,0,0]}'

const l = Model.parseStatus(local)
check("local parses", l.ok, true)
check("local title", l.title, "probe441")
check("local is not a stream", l.isStream, false)
check("local keeps the fractional dB", l.volumeDb, -6.041199826559248)
check("local state", l.state, "playing")

// Byte for byte from a real Navidrome track, tokens replaced. Note stream:true is set
// for library tracks as well as radio, so it cannot be the seekability test.
const nav = '{"ok":true,"state":"playing","track":{"title":"Billie (Loving Arms)","artist":"Fred again..","album":"Actual Life 2","genre":"Electronic","path":"https://music.example.com/rest/stream?c=cliamp&f=json&format=raw&id=rrH30XR3&s=SALT&t=TOKEN&u=USER&v=1.0.0","year":2021,"track_number":13,"duration_secs":217,"index":40,"stream":true},"position":37.49,"duration":217,"index":40,"total":44,"shuffle":false,"repeat":"Off"}'

const n = Model.parseStatus(nav)
check("navidrome parses", n.ok, true)
check("navidrome title", n.title, "Billie (Loving Arms)")
check("navidrome artist", n.artist, "Fred again..")
check("navidrome album", n.album, "Actual Life 2")
check("navidrome duration", n.durationSec, 217)
check("navidrome position", n.positionSec, 37.49)
check("navidrome is flagged a stream", n.isStream, true)
check("navidrome queue depth", n.total, 44)

// A library track has a duration, radio does not, which is the real seekability test.
check("radio has no duration", Model.parseStatus(radio).durationSec, 0)

check("cover art is derived from the stream url",
  Model.coverArtUrlFromStreamPath(n.path, 300),
  "https://music.example.com/rest/getCoverArt?c=cliamp&id=rrH30XR3&s=SALT&t=TOKEN&u=USER&v=1.0.0&size=300")
check("cover art needs a stream url", Model.coverArtUrlFromStreamPath("http://radio.example/stream", 300), "")

// Jellyfin and Tidal paths, the shapes cliamp 2.4.1 reports in status.
const jf = "http://jellyfin.example:8096/Items/0f1e2d3c/Download?ApiKey=K1&api_key=K1"
check("jellyfin cover keeps only the key", Model.jellyfinArtUrlFromPath(jf, 300),
  "http://jellyfin.example:8096/Items/0f1e2d3c/Images/Primary?maxHeight=300&api_key=K1")
check("jellyfin under a base path", Model.jellyfinArtUrlFromPath("https://h/jf/Items/a1/Download?api_key=K", 600),
  "https://h/jf/Items/a1/Images/Primary?maxHeight=600&api_key=K")
check("jellyfin direct stream url", Model.jellyfinArtUrlFromPath("http://h:8096/Audio/a1/stream?static=true&api_key=K", 300),
  "http://h:8096/Items/a1/Images/Primary?maxHeight=300&api_key=K")
check("jellyfin direct stream with an extension", Model.jellyfinArtUrlFromPath("http://h:8096/Audio/a1/stream.flac?api_key=K", 300),
  "http://h:8096/Items/a1/Images/Primary?maxHeight=300&api_key=K")
check("jellyfin without a key yields nothing", Model.jellyfinArtUrlFromPath("http://h/Items/a1/Download?x=1", 300), "")
check("a radio stream is not jellyfin", Model.jellyfinArtUrlFromPath("http://radio.example/stream", 300), "")
check("a jellyfin cover shares the stream origin",
  Model.urlOrigin(Model.jellyfinArtUrlFromPath(jf, 300)) === Model.urlOrigin(jf), true)
check("a tidal track id", Model.tidalTrackId("tidal://track/1234567"), "1234567")
check("a tidal album is not a track", Model.tidalTrackId("tidal://album/7654321"), "")
check("no tidal id in a url", Model.tidalTrackId(jf), "")
check("cover art refuses plaintext", Model.coverArtUrlFromStreamPath("http://music.example.com/rest/stream?id=1&u=a&t=b&s=c", 300), "")
check("cover art of a local file", Model.coverArtUrlFromStreamPath("/tmp/x.flac", 300), "")
check("cover art of nothing", Model.coverArtUrlFromStreamPath("", 300), "")

check("format=raw is not transcoded", Model.transcodedFromPath(n.path), false)
check("a missing format=raw is transcoded",
  Model.transcodedFromPath("https://music.example.com/rest/stream?id=1&format=mp3"), true)
check("a local file is not transcoded", Model.transcodedFromPath("/tmp/x.flac"), false)

// A daemon with nothing loaded omits track entirely and reports index -1.
const empty = Model.parseStatus('{"ok":true,"state":"stopped","volume":-30,"index":-1,"shuffle":false,"repeat":"Off","mono":false,"speed":1}')
check("empty parses", empty.ok, true)
check("empty title", empty.title, "")
check("empty is not a stream", empty.isStream, false)
check("empty total defaults to zero", empty.total, 0)

// cliamp exits 1 and prints this when no socket exists.
const down = Model.parseStatus("cliamp is not running (no socket at /home/user/.config/cliamp/cliamp.sock)")
check("down is not ok", down.ok, false)
check("down still returns the full shape", Object.keys(down).sort(), Object.keys(Model.defaultStatus()).sort())
check("down records why", down.lastError.length > 0, true)

check("empty input is not ok", Model.parseStatus("").ok, false)
check("null input does not throw", Model.parseStatus(null).ok, false)

// PipeWire publishes the stream rate as a period, so 1/44100 means 44100 Hz.
check("node.rate parses", Model.rateFromNodeProps({ "node.rate": "1/44100" }), 44100)
check("node.rate 96k", Model.rateFromNodeProps({ "node.rate": "1/96000" }), 96000)
check("missing node.rate is zero", Model.rateFromNodeProps({}), 0)
check("malformed node.rate is zero", Model.rateFromNodeProps({ "node.rate": "44100" }), 0)
check("null props is zero", Model.rateFromNodeProps(null), 0)

// pactl list short sinks, tab separated: id, name, driver, format, state
check("pactl rate parses", Model.sinkRateFromPactl("55\talsa_output.pci-0000_00_1f.3.analog-stereo\tPipeWire\ts32le 2ch 44100Hz\tRUNNING"), 44100)
check("pactl rate 48k", Model.sinkRateFromPactl("55\tx\tPipeWire\ts32le 2ch 48000Hz\tIDLE"), 48000)
check("pactl garbage is zero", Model.sinkRateFromPactl("nonsense"), 0)
check("pactl empty is zero", Model.sinkRateFromPactl(""), 0)

// omarchy-audio-sink-availability, one sink per line, name then a 0 or 1.
check("availability marks a live sink", Model.parseSinkAvailability("alsa_output.x\t1"), { "alsa_output.x": true })
check("availability marks a dead sink", Model.parseSinkAvailability("hdmi.y\t0"), { "hdmi.y": false })
check("availability handles both", Model.parseSinkAvailability("a\t1\nb\t0"), { a: true, b: false })
check("availability ignores junk", Model.parseSinkAvailability("nonsense\n\n"), {})
check("availability of nothing", Model.parseSinkAvailability(""), {})

// cliamp playlist list, byte for byte from the box.
check("playlists parse", Model.parsePlaylists("  Recently Played  8 tracks"), [{ name: "Recently Played", count: 8 }])
check("a singular track parses", Model.parsePlaylists("  Solo  1 track"), [{ name: "Solo", count: 1 }])
check("several playlists", Model.parsePlaylists("  A  2 tracks\n  B B  10 tracks"), [{ name: "A", count: 2 }, { name: "B B", count: 10 }])
check("a header line is ignored", Model.parsePlaylists("No playlists found."), [])
check("empty playlist output", Model.parsePlaylists(""), [])

// cliamp outputs a fixed rate, so a known source rate is required before the full
// claim is made. Measured: a 48 kHz file leaves cliamp at 44100 with default config.
// cliamp accepts only these output rates, so 88.2 can never be played natively.
check("44.1 is a supported output rate", Model.isSupportedOutputRate(44100), true)
check("96 is supported", Model.isSupportedOutputRate(96000), true)
check("88.2 is not", Model.isSupportedOutputRate(88200), false)
check("zero is not", Model.isSupportedOutputRate(0), false)

// One NDJSON frame from {"cmd":"bands"}, byte for byte from the docs.
check("bands parse", Model.parseBands('{"ok":true,"visualizer":"Bars","bands":[0.93,0.81,0.62]}'), [0.93, 0.81, 0.62])
check("bands clamp above one", Model.parseBands('{"ok":true,"bands":[1.4,-0.2]}'), [1, 0])
check("a failed frame yields nothing", Model.parseBands('{"ok":false,"error":"x"}'), [])
check("garbage yields nothing", Model.parseBands("not json"), [])
check("empty yields nothing", Model.parseBands(""), [])

// One mixed array from `cliamp-library search`, the shape the helper prints.
const mixed = '[{"kind":"album","id":"a1","name":"Discovery","artist":"Daft Punk","songCount":14},' +
  '{"kind":"song","id":"s1","name":"One More Time","artist":"Daft Punk","album":"Discovery","duration":320}]'

check("an album row parses", Model.parseResults(mixed)[0],
  { kind: "album", id: "a1", name: "Discovery", artist: "Daft Punk", album: "", songCount: 14, duration: 0 })
check("a song row parses", Model.parseResults(mixed)[1],
  { kind: "song", id: "s1", name: "One More Time", artist: "Daft Punk", album: "Discovery", songCount: 0, duration: 320 })
check("an untagged row is an album",
  Model.parseResults('[{"id":"a1","name":"x"}]').map(function (r) { return r.kind }), ["album"])
check("an unknown kind falls back to album",
  Model.parseResults('[{"kind":"artist","id":"a1","name":"x"}]').map(function (r) { return r.kind }), ["album"])
check("a row without an id is skipped", Model.parseResults('[{"name":"x"}]'), [])
check("garbage results yield nothing", Model.parseResults("nope"), [])
check("empty results", Model.parseResults("[]"), [])

// Rows from the v2 provider path, as `cliamp-library` prints them on cliamp 2.x.
const provided = '[{"kind":"playlist","provider":"tidal","providerName":"Tidal","id":"p1","name":"Late Night Jazz","songCount":42},' +
  '{"kind":"station","provider":"radio","providerName":"Radio","id":"radio:ab12","name":"101 SMOOTH JAZZ"}]'
check("a provider playlist keeps its kind and source", Model.parseResults(provided)[0],
  { kind: "playlist", id: "p1", name: "Late Night Jazz", artist: "", album: "", songCount: 42, duration: 0, provider: "tidal", providerName: "Tidal" })
check("a station keeps its kind", Model.parseResults(provided)[1].kind, "station")
check("a provider name falls back to its key",
  Model.parseResults('[{"kind":"album","provider":"jellyfin","id":"a1","name":"x"}]')[0].providerName, "jellyfin")
check("a Subsonic row carries no provider",
  Model.parseResults('[{"kind":"album","id":"a1","name":"x"}]')[0].provider, undefined)

// Built by the real producer, so a field rename in parsePlaylists breaks this too.
const saved = Model.parsePlaylists("  Recently Played  55 tracks\n  cliampui  12 tracks\n")

check("the scratch playlist is never a row",
  Model.matchPlaylists(saved, "").map(function (r) { return r.name }),
  ["Recently Played"])
check("a playlist row is typed and carries its count",
  Model.matchPlaylists(saved, "")[0],
  { kind: "playlist", id: "Recently Played", name: "Recently Played", artist: "", album: "", songCount: 55, duration: 0 })
check("playlists filter on the query, case insensitively",
  Model.matchPlaylists(saved, "RECENT").map(function (r) { return r.name }),
  ["Recently Played"])
check("searching for the scratch name still finds nothing",
  Model.matchPlaylists(saved, "cliampui"), [])
check("no playlists is not an error", Model.matchPlaylists(null, "x"), [])

// Byte for byte from the socket, the undocumented lyrics reply measured on the box.
const lyricsReply = '{"ok":true,"lyrics":[{"start":30.23,"text":"One more time"},{"start":33.5,"text":"Celebrate"},{"start":37,"text":"and dance so free"}]}'

check("a lyrics reply is not mistaken for a status", Model.messageKind(lyricsReply), "lyrics")
check("a status reply is a status", Model.messageKind(radio), "status")
check("a history reply is neither", Model.messageKind('{"ok":true,"history":[]}'), "history")
// Routing one of these to parseStatus blanked the track on every command.
check("a bare acknowledgement is not a status", Model.messageKind('{"ok":true}'), "ack")
check("an acknowledgement carrying a field is still not a status", Model.messageKind('{"ok":true,"shuffle":false}'), "ack")
check("the no-lyrics error is routed as the lyrics reply it answers",
  Model.messageKind('{"ok":false,"error":"no lyrics found"}'), "lyrics")
check("any other command error is an acknowledgement",
  Model.messageKind('{"ok":false,"error":"playlist not found"}'), "ack")
check("an error that merely mentions lyrics is still an acknowledgement",
  Model.messageKind('{"ok":false,"error":"playlist lyrics-2019 not found"}'), "ack")
check("an error reply carrying a state is still a status",
  Model.messageKind('{"ok":false,"state":"stopped","error":"x"}'), "status")

// `omarchy bar set <id> <key> true` stores the string, not the boolean, without --json.
check("the string the bar CLI writes counts as true", Model.asBool("true", false), true)
check("and its opposite counts as false", Model.asBool("false", true), false)
check("a real boolean is passed through", Model.asBool(true, false), true)
check("an unset setting takes the fallback", Model.asBool(undefined, true), true)
check("anything else takes the fallback", Model.asBool("yes", false), false)

check("a failed acknowledgement gives up its error",
  Model.ackError('{"ok":false,"error":"playlist not found"}'), "playlist not found")
check("a successful acknowledgement carries no error",
  Model.ackError('{"ok":true}'), "")
check("a garbage frame carries no error", Model.ackError("not json"), "")
check("an empty frame carries no error", Model.ackError(""), "")
check("garbage is not a status either", Model.messageKind("not json"), "ack")
check("an empty frame is nothing at all", Model.messageKind(""), "none")
check("a whitespace frame is nothing at all", Model.messageKind("   \n"), "none")
check("a status is the reply that carries state", Model.messageKind('{"ok":true,"state":"playing"}'), "status")
check("a stopped status is still a status", Model.messageKind('{"ok":false,"state":"stopped"}'), "status")
check("a command error yields no lyrics", Model.parseLyrics('{"ok":false,"error":"no lyrics found"}'), [])

check("the latency helper output parses", Model.latencyMs("167\n"), 167)
check("an unknown latency is zero, which compensates nothing", Model.latencyMs("0"), 0)
check("garbage latency is zero", Model.latencyMs("what"), 0)
check("a negative latency is refused", Model.latencyMs("-40"), 0)

check("lyrics parse", Model.parseLyrics(lyricsReply).length, 3)
check("a lyric keeps its timestamp", Model.parseLyrics(lyricsReply)[0], { start: 30.23, text: "One more time" })
check("a track with no lyrics is empty, not an error", Model.parseLyrics('{"ok":true,"lyrics":[]}'), [])
check("an empty line is dropped", Model.parseLyrics('{"ok":true,"lyrics":[{"start":1,"text":""}]}'), [])
check("garbage lyrics yield nothing", Model.parseLyrics("nope"), [])

const lines = Model.parseLyrics(lyricsReply)
check("before the first line nothing is active", Model.activeLyricIndex(lines, 10), -1)
check("the first line activates on its timestamp", Model.activeLyricIndex(lines, 30.23), 0)
check("the line being sung is the last one started", Model.activeLyricIndex(lines, 35), 1)
check("the final line stays active to the end", Model.activeLyricIndex(lines, 900), 2)
check("no lyrics means no active line", Model.activeLyricIndex([], 5), -1)
check("a missing list is not an error", Model.activeLyricIndex(null, 5), -1)

check("bit-perfect needs the source rate to agree",
  Model.verdict({ sourceRate: 44100, streamRate: 44100, sinkRate: 44100, unityGain: true, eqFlat: true, transcoded: false, codec: "FLAC" }),
  { ok: true, text: "FLAC 44.1 kHz · bit-perfect" })

check("an unknown source rate stops short of the claim",
  Model.verdict({ streamRate: 44100, sinkRate: 44100, unityGain: true, eqFlat: true, transcoded: false, codec: "FLAC" }),
  { ok: false, text: "FLAC 44.1 kHz · no resampling after cliamp" })

check("cliamp resampling the file is named",
  Model.verdict({ sourceRate: 48000, streamRate: 44100, sinkRate: 44100, unityGain: true, eqFlat: true, transcoded: false, codec: "FLAC" }),
  { ok: false, text: "48 → 44.1 kHz · cliamp resampled" })

check("resampled names both rates",
  Model.verdict({ streamRate: 44100, sinkRate: 48000, unityGain: true, transcoded: false, codec: "FLAC" }),
  { ok: false, text: "44.1 → 48 kHz · resampled" })

// The measured trap: a force was requested, this DAC has no 88.2, PipeWire silently
// lands on 96, and only the requested rate reveals that the DAC is what refused.
check("nearest-rate substitution is named",
  Model.verdict({ streamRate: 88200, sinkRate: 96000, unityGain: true, transcoded: false, codec: "FLAC", requestedRate: 88200 }),
  { ok: false, text: "88.2 → 96 kHz · output has no 88.2" })

// Same rates, but nothing was forced, so the DAC is not the thing to blame.
check("an unforced mismatch does not blame the DAC",
  Model.verdict({ streamRate: 88200, sinkRate: 96000, unityGain: true, transcoded: false, codec: "FLAC", requestedRate: 0 }),
  { ok: false, text: "88.2 → 96 kHz · resampled" })

check("bluez codec is named", Model.bluetoothCodecLabel({ "api.bluez5.codec": "sbc_xq" }), "SBC-XQ")
check("aac is named", Model.bluetoothCodecLabel({ "api.bluez5.codec": "aac" }), "AAC")
check("an unknown codec still shows", Model.bluetoothCodecLabel({ "api.bluez5.codec": "wibble" }), "WIBBLE")
check("a wired sink has no codec", Model.bluetoothCodecLabel({ "node.name": "alsa_output.x" }), "")
check("no props, no codec", Model.bluetoothCodecLabel(null), "")

// A2DP re-encodes, so matching the rate would still not make it bit-perfect.
check("a bluetooth link is called lossy, not merely resampled",
  Model.verdict({ streamRate: 44100, sinkRate: 48000, unityGain: true, transcoded: false, codec: "", requestedRate: 44100, lossyLink: "SBC-XQ" }),
  { ok: false, text: "44.1 kHz · SBC-XQ · lossy" })

check("even matched rates over bluetooth are not bit-perfect",
  Model.verdict({ streamRate: 48000, sinkRate: 48000, unityGain: true, transcoded: false, codec: "FLAC", requestedRate: 0, lossyLink: "AAC" }),
  { ok: false, text: "48 kHz · AAC · lossy" })

// AirPods on SBC-XQ hold the link at 48 kHz, so a 44.1 track is refused the same way.
check("a wired output that refuses a rate is still named",
  Model.verdict({ streamRate: 44100, sinkRate: 48000, unityGain: true, transcoded: false, codec: "", requestedRate: 44100 }),
  { ok: false, text: "44.1 → 48 kHz · output has no 44.1" })

// A force that the sink honoured is not a substitution either.
check("an honoured force reports bit-perfect",
  Model.verdict({ sourceRate: 44100, streamRate: 44100, sinkRate: 44100, unityGain: true, playerUnity: true, eqFlat: true, transcoded: false, codec: "FLAC", requestedRate: 44100 }),
  { ok: true, text: "FLAC 44.1 kHz · bit-perfect" })

// cliamp calls an untouched EQ "Custom", so only the band values can be trusted.
check("an untouched EQ is flat", Model.parseStatus(local).eqFlat, true)
check("a raised band is not flat",
  Model.parseStatus('{"ok":true,"state":"playing","eq_bands":[0,0,3,0,0,0,0,0,0,0]}').eqFlat, false)
check("a missing eq is treated as flat",
  Model.parseStatus('{"ok":true,"state":"playing"}').eqFlat, true)

check("EQ breaks it even when rates and gain are right",
  Model.verdict({ streamRate: 44100, sinkRate: 44100, unityGain: true, eqFlat: false, transcoded: false, codec: "FLAC" }),
  { ok: false, text: "FLAC 44.1 kHz · EQ applied" })

check("an unmeasured stage is not named, it is just volume",
  Model.verdict({ streamRate: 44100, sinkRate: 44100, unityGain: false, transcoded: false, codec: "FLAC" }),
  { ok: false, text: "FLAC 44.1 kHz · volume applied" })

check("cliamp's own gain is named, because the panel slider cannot correct it",
  Model.verdict({ streamRate: 44100, sinkRate: 44100, unityGain: false, playerUnity: false, transcoded: false, codec: "FLAC" }),
  { ok: false, text: "FLAC 44.1 kHz · cliamp volume applied" })

check("a known player gain at unity blames the output stage",
  Model.verdict({ streamRate: 44100, sinkRate: 44100, unityGain: false, playerUnity: true, transcoded: false, codec: "FLAC" }),
  { ok: false, text: "FLAC 44.1 kHz · output volume applied" })

check("a moved player gain blocks the claim even if the caller says unity",
  Model.verdict({ sourceRate: 44100, streamRate: 44100, sinkRate: 44100, unityGain: true, playerUnity: false, eqFlat: true, transcoded: false, codec: "FLAC" }),
  { ok: false, text: "FLAC 44.1 kHz · cliamp volume applied" })

// The claim is only made when every condition was read, so an unread one stops short.
check("an unread gain stops short of the claim rather than naming a stage",
  Model.verdict({ sourceRate: 44100, streamRate: 44100, sinkRate: 44100, eqFlat: true, transcoded: false, codec: "FLAC" }),
  { ok: false, text: "FLAC 44.1 kHz · no resampling after cliamp" })

check("an unread EQ stops short of the claim",
  Model.verdict({ sourceRate: 44100, streamRate: 44100, sinkRate: 44100, unityGain: true, playerUnity: true, transcoded: false, codec: "FLAC" }),
  { ok: false, text: "FLAC 44.1 kHz · no resampling after cliamp" })

check("an unread transcode flag stops short of the claim",
  Model.verdict({ sourceRate: 44100, streamRate: 44100, sinkRate: 44100, unityGain: true, playerUnity: true, eqFlat: true, codec: "FLAC" }),
  { ok: false, text: "FLAC 44.1 kHz · no resampling after cliamp" })

check("a transcoded stream can never be bit-perfect",
  Model.verdict({ streamRate: 44100, sinkRate: 44100, unityGain: true, transcoded: true, codec: "MP3" }),
  { ok: false, text: "MP3 · transcoded by server" })

check("unknown rates say nothing",
  Model.verdict({ streamRate: 0, sinkRate: 0, unityGain: true, transcoded: false, codec: "" }),
  { ok: false, text: "" })

check("zero time", Model.formatTime(0), "0:00")
check("one minute 47", Model.formatTime(107), "1:47")
check("over an hour", Model.formatTime(3723), "1:02:03")
check("negative is clamped", Model.formatTime(-5), "0:00")
check("fractional seconds floor", Model.formatTime(107.9), "1:47")
check("non-numeric is zero", Model.formatTime("x"), "0:00")

check("error whitespace collapses", Model.elideError("a\n\n  b"), "a b")
check("long error is cut", Model.elideError("x".repeat(300)).length, Model.MAX_ERROR_CHARS)
check("empty error stays empty", Model.elideError(""), "")

// cliamp 2.x socket protocol, request and reply shapes measured on 2.4.1.
check("v1 status becomes runtime.status", JSON.parse(Model.v2Request('{"cmd":"status"}')),
  { version: 2, method: "runtime.status" })
check("a verb becomes an operation submit", JSON.parse(Model.v2Request('{"cmd":"seek","value":-5}')),
  { version: 2, method: "operation.submit", operation: "seek", params: { value: -5 } })
check("a load keeps its playlist", JSON.parse(Model.v2Request('{"cmd":"load","playlist":"A B"}')).params, { playlist: "A B" })
check("garbage makes no request", Model.v2Request("nope"), "")
check("a job request", JSON.parse(Model.v2JobRequest("abc")), { version: 2, method: "job.get", job_id: "abc" })

check("a v1 line is not v2", Model.fromV2('{"ok":true,"state":"playing"}'), null)
check("the version refusal asks for an upgrade",
  Model.fromV2('{"version":2,"ok":false,"error":{"code":"invalid_version","message":"unsupported protocol version"}}').kind, "upgrade")
const snap = Model.fromV2('{"version":2,"ok":true,"snapshot":{"state":"playing","position":3.5,"duration":300,"total":24,' +
  '"track":{"title":"Song","artist":"Artist","path":"http://h/Items/a/Download?api_key=K","duration_secs":300,"stream":true}}}')
check("a snapshot is a status", snap.kind, "status")
const parsedSnap = Model.parseStatus(snap.text)
check("a snapshot parses to the track path", parsedSnap.path, "http://h/Items/a/Download?api_key=K")
check("a snapshot omits unity volume, read as 0 dB", parsedSnap.volumeDb, 0)
check("a snapshot keeps its position", parsedSnap.positionSec, 3.5)
check("a queued lyrics job is pending",
  Model.fromV2('{"version":2,"ok":true,"job":{"id":"j1","operation":"lyrics","state":"queued"}}'),
  { kind: "pending", text: "lyrics", jobId: "j1" })
const noLyrics = Model.fromV2('{"version":2,"ok":true,"job":{"id":"j1","operation":"lyrics","state":"failed",' +
  '"error":{"code":"internal_error","message":"operation failed","detail":"no lyrics found"}}}')
check("a failed lyrics job is a lyrics reply", noLyrics.kind, "lyrics")
check("no lyrics reads as none", Model.parseLyrics(noLyrics.text), [])
const someLyrics = Model.fromV2('{"version":2,"ok":true,"job":{"id":"j1","operation":"lyrics","state":"succeeded",' +
  '"result":{"ok":true,"lyrics":[{"start":30.23,"text":"One more time"}]}}}')
check("lyrics from a finished job", Model.parseLyrics(someLyrics.text).length, 1)
check("a finished verb is an ack",
  Model.fromV2('{"version":2,"ok":true,"job":{"id":"j2","operation":"next","state":"succeeded","result":{"ok":true}},"snapshot":{"state":"playing"}}').kind, "ack")
check("a failed verb carries its error",
  Model.ackError(Model.fromV2('{"version":2,"ok":true,"job":{"id":"j3","operation":"load","state":"failed","error":{"message":"operation failed","detail":"playlist not found"}}}').text),
  "playlist not found")

// Grouping by source. Rows in list order, local first, as Service builds them.
const localRow = { kind: "playlist", id: "Favorites", name: "Favorites" }
const jfA = { kind: "playlist", provider: "jellyfin", providerName: "Jellyfin", id: "j1", name: "Album One" }
const jfB = { kind: "playlist", provider: "jellyfin", providerName: "Jellyfin", id: "j2", name: "Album Two" }
const tdA = { kind: "album", provider: "tidal", providerName: "Tidal", id: "t1", name: "Album Three" }
const mixedSources = [localRow, jfA, jfB, tdA]
const names = function (rows) { return rows.map(function (r) { return r.kind + ":" + r.name }) }

check("a browse starts with every folder closed", names(Model.groupResults(mixedSources, {}, "")),
  ["playlist:Favorites", "source:Jellyfin", "source:Tidal"])
check("an open folder shows its rows beneath it", names(Model.groupResults(mixedSources, { tidal: true }, "")),
  ["playlist:Favorites", "source:Jellyfin", "source:Tidal", "album:Album Three"])
const folder = Model.groupResults(mixedSources, {}, "")[1]
check("a folder carries its source and size", [folder.source, folder.songCount, folder.expanded, folder.collapsible], ["jellyfin", 2, false, true])
check("a folder is a source row", Model.isSourceRow(folder), true)
check("a playlist is not", Model.isSourceRow(localRow), false)
const searched = Model.groupResults(mixedSources, {}, "album")
check("a search shows every folder open", names(searched),
  ["playlist:Favorites", "source:Jellyfin", "playlist:Album One", "playlist:Album Two", "source:Tidal", "album:Album Three"])
check("a search heading does not fold", searched[1].collapsible, false)
check("rows under a folder are marked", searched[2].inGroup, true)
check("the marking never touches the input row", jfA.inGroup, undefined)
check("a single source needs no folder", names(Model.groupResults([localRow, jfA, jfB], {}, "")),
  ["playlist:Favorites", "playlist:Album One", "playlist:Album Two"])
check("rows with no source stay flat", names(Model.groupResults([localRow], {}, "")), ["playlist:Favorites"])
check("nothing groups to nothing", Model.groupResults(null, {}, ""), [])
check("the count ignores folders", Model.playableCount(Model.groupResults(mixedSources, {}, "")), 1)
check("and counts every row given it", Model.playableCount(mixedSources), 4)
const opened = Model.toggledSource({}, "tidal")
check("a toggle opens", opened, { tidal: true })
check("a toggle closes", Model.toggledSource(opened, "tidal"), { tidal: false })
check("a toggle makes a new object", Model.toggledSource(opened, "jellyfin") !== opened, true)

// ---- cliamp 3.x socket protocol, shapes measured on 3.0.2 ----
check("v3 status asks state.get, routed by id", Model.v3Request('{"cmd":"status"}'), '{"version":3,"id":"state.get","method":"state.get"}')
check("v3 seek sends a delta", Model.v3Request('{"cmd":"seek","value":-5}'), '{"version":3,"id":"player.seek","method":"player.seek","params":{"delta":-5}}')
check("v3 load names the playlist", Model.v3Request('{"cmd":"load","playlist":"Road trip"}'), '{"version":3,"id":"queue.load","method":"queue.load","params":{"playlist":"Road trip"}}')
check("v3 drops an unknown verb", Model.v3Request('{"cmd":"bogus"}'), "")
check("a v3 refusal of a v1 line upgrades", Model.fromV3('{"version":3,"ok":false,"error":{"code":"invalid_version","message":"x"}}').kind, "upgrade")
check("a v2 line is not v3", Model.fromV3('{"version":2,"snapshot":{}}'), null)
const v3State = {
  player: { state: "playing", position: 4, duration: 282.7, seekable: true },
  track: { path: "http://h/Items/1/Download", title: "T", artist: "A", album: "B", duration: 282, stream: true },
  queue: { index: 2, length: 9, shuffle: true, repeat: "one" },
  settings: { volume: -3, eq: { preset: "Flat", bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 1] }, visualizer: "Bars" }
}
const v3Status = Model.parseStatus(Model.fromV3(JSON.stringify({ version: 3, id: "state.get", ok: true, result: v3State })).text)
check("v3 state flattens to the v1 status", [v3Status.ok, v3Status.state, v3Status.title, v3Status.positionSec, v3Status.durationSec, v3Status.total, v3Status.index, v3Status.shuffle, v3Status.repeat, v3Status.volumeDb, v3Status.isStream, v3Status.eqFlat],
  [true, "playing", "T", 4, 282.7, 9, 2, true, "One", -3, true, false])
check("v3 stopped state has no track", Model.parseStatus(Model.fromV3('{"version":3,"id":"state.get","ok":true,"result":{"player":{"state":"stopped"},"track":null,"queue":{"repeat":"off"}}}').text).title, "")
check("a v3 command reply carries its state", Model.fromV3(JSON.stringify({ version: 3, id: "player.next", ok: true, result: { state: v3State } })).kind, "status")
check("v3 lyrics read lines", Model.parseLyrics(Model.fromV3('{"version":3,"id":"lyrics.get","ok":true,"result":{"synced":true,"lines":[{"start":1.5,"text":"hi"}]}}').text), [{ start: 1.5, text: "hi" }])
const v3NoLyrics = Model.fromV3('{"version":3,"id":"lyrics.get","ok":false,"error":{"code":"not_found","message":"no lyrics found"}}')
check("v3 missing lyrics still answer the lyrics slot", [v3NoLyrics.kind, Model.parseLyrics(v3NoLyrics.text)], ["lyrics", []])
check("v3 command error surfaces", Model.ackError(Model.fromV3('{"version":3,"id":"queue.load","ok":false,"error":{"code":"not_found","message":"no playlist"}}').text), "no playlist")

console.log(failures === 0 ? "all model tests passed" : failures + " failing")
if (failures > 0) Deno.exit(1)

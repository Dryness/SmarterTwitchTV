/* Ad blocking checks: the apk playlist filter (compiled javac-time like request-dispatcher-tests)
 * and the web pre-playback ad probe chain from PlayHLS.js. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const {spawnSync} = require('child_process');
const vm = require('vm');
const assert = require('assert');

const output = fs.mkdtempSync(path.join(os.tmpdir(), 'sptv-adfilter-'));
const bin = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin') + path.sep : '';

try {
    for (const [command, args] of [
        [
            'javac',
            [
                '--release',
                '8',
                '-d',
                output,
                'apk/app/src/main/java/com/fgl27/twitch/DataSource/AdPlaylistFilter.java',
                'release/scripts/java/android/net/Uri.java',
                'release/scripts/java/android/util/Log.java',
                'release/scripts/java/com/google/common/io/ByteStreams.java',
                'release/scripts/java/AdPlaylistFilterTest.java'
            ]
        ],
        ['java', ['-cp', output, 'com.fgl27.twitch.DataSource.AdPlaylistFilterTest']]
    ]) {
        const result = spawnSync(bin + command, args, {encoding: 'utf8'});
        if (result.stderr) process.stderr.write(result.stderr);
        if (result.error) throw result.error;
        if (result.status !== 0) throw new Error(command + ' failed with exit ' + result.status + ': ' + result.stdout);
        if (result.stdout) process.stdout.write(result.stdout);
    }
} finally {
    fs.rmSync(output, {recursive: true, force: true});
}

/* Web probe chain: every variant of the master must be checked before playback, a dirty
 * variant rotates the player type instead of starting playback. */
const source = fs.readFileSync('app/specific/PlayHLS.js', 'utf8');
let passed = 0;
function checkEqual(value, expected, label) {
    assert.strictEqual(value, expected, label + ' (got ' + JSON.stringify(value) + ')');
    passed++;
}

function makeSandbox() {
    const s = {
        OSInterface_calls: [],
        timeouts: [],
        delays: [],
        logs: []
    };

    s.OSInterface_XmlHttpGetFull = function () {
        const call = {url: arguments[0], args: [].slice.call(arguments)};
        s.OSInterface_calls.push(call);
        s.lastCall = call;
        return call;
    };
    s.DefaultHttpGetTimeout = 20000;
    s.Main_Log = function (message) {
        s.logs.push(message);
    };
    s.Main_A_includes_B = function (a, b) {
        return String(a).indexOf(b) !== -1;
    };
    s.Main_SafeJsonParse = function (text, fallback) {
        var fb = fallback !== undefined ? fallback : null;
        if (text === null || text === undefined || text === '' || (typeof text === 'string' && !text.trim())) return fb;
        try {
            return JSON.parse(text);
        } catch (e) {
            return fb;
        }
    };
    s.Main_setTimeout = function (fn, delay) {
        s.timeouts.push(fn);
        s.delays.push(delay);
    };
    //globals only referenced by the retry rotation handoff (PlayHLS_GetToken)
    s.PlayClip_BaseUrl = 'https://gql.twitch.tv/gql';
    s.Play_Headers = '[]';
    s.clientIdHeader = 'Client-ID';
    s.AddCode_backup_client_id = 'the-client-id';
    //A logged out user by default, so the ladder only rotates the player types; a test sets
    //hasToken for the signed-out rungs
    s.hasToken = false;
    s.AddUser_UserHasToken = function () {
        return s.hasToken;
    };
    s.testCallback = function (result) {
        s.finished = result;
    };
    //The main player load callback: only its loads track the 360p session and its restore
    s.Play_loadDataResult = function (result) {
        s.finished = result;
    };
    //Play.js side of the reload flow (ad escape rounds and the quality restore)
    s.kept = 0;
    s.Play_AdReloadKept = function () {
        s.kept++;
    };
    //Play.js keeps an ad free session found while nothing is frozen for the freeze to come; the
    //default answer keeps the probe chain switching to it at once, like on an apk without buffer
    s.Play_AdCleanKept = function () {
        return false;
    };
    s.Play_isOn = true;
    s.Play_isEndDialogVisible = function () {
        return false;
    };
    s.Play_data = {data: [0, 1, 2, 3, 4, 5, 'chan']};
    s.Play_loadDataId = 0;
    s.loads = [];
    s.Play_loadData = function (synchronous, keepCurrentOnAds) {
        s.Play_loadDataId = 1000 + s.loads.length;
        s.PlayHLS_AdKeepCurrentId = keepCurrentOnAds ? s.Play_loadDataId : 0;
        s.loads.push({synchronous: synchronous, keep: keepCurrentOnAds, id: s.Play_loadDataId});
    };

    vm.createContext(s);
    vm.runInContext(source, s);

    return s;
}

//Respond to the newest request as if it were a variant playlist probe; ads is false, or how many
//seconds of ad the probed playlist holds (a 2 s preroll by default)
function respondProbe(s, ads) {
    const call = s.OSInterface_calls.slice().reverse().find(c => {
        const state = s.PlayHLS_AdRetryStates[c.args[6]];
        return c.args[5] === 'PlayHLS_AdProbeResult' && state && state.pending && state.pending[c.args[10]];
    });
    assert.ok(call, 'probe request expected');
    let text = '#EXTM3U\n#EXTINF:2.000,live\nhttps://host/live.ts\n';
    if (ads) {
        text = '#EXTM3U\n#EXTINF:2.000,Amazon|123\nhttps://host/ad.ts\n#EXTINF:2.000,live\nhttps://host/live.ts\n';
    }
    //callback(result, checkResult, check_1..check_5, callBackSuccess)
    s[call.args[5]](
        JSON.stringify({status: 200, responseText: text}),
        call.args[6],
        call.args[7],
        call.args[8],
        call.args[9],
        call.args[10],
        call.args[11],
        call.args[12]
    );
}

const master =
    '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://host/v1/playlist/v1.m3u8\n' +
    '#EXT-X-STREAM-INF:BANDWIDTH=2\nhttps://host/v1/playlist/v2.m3u8\n' +
    '#EXT-X-STREAM-INF:BANDWIDTH=3\nhttps://host/v1/playlist/v3.m3u8\n';
const masterResult = JSON.stringify({status: 200, responseText: master, checkResult: 'x'});

function startProbe(s) {
    return s.PlayHLS_AdCheckOrRetry(masterResult, 'chk', '1', 'chan', '9', 'testCallback');
}

//Same, as a main player load
function startMainProbe(s, result) {
    return s.PlayHLS_AdCheckOrRetry(result || masterResult, 'chk', '1', 'chan', '9', 'Play_loadDataResult');
}

//Six qualities take two waves with equal network times. Slow replies cannot block refill.
(function () {
    const s = makeSandbox();
    const six = JSON.stringify({status: 200, responseText: master + master.replace(/host/g, 'other')});
    checkEqual(startMainProbe(s, six), true, 'caller waits for probes');
    checkEqual(s.OSInterface_calls.length, 3, 'three probes in flight');
    function answer(i) {
        const args = s.OSInterface_calls[i].args;
        s[args[5]](JSON.stringify({status: 200, responseText: '#EXTM3U'}), ...args.slice(6, 13));
    }
    answer(1);
    answer(1);
    checkEqual(s.OSInterface_calls.length, 4, 'duplicate reply cannot refill twice');
    [2, 0, 5, 3].forEach(answer);
    checkEqual(s.finished, undefined, 'wait for the last outstanding variant');
    checkEqual(new Set(s.OSInterface_calls.map(c => c.url)).size, 6, 'every quality checked');
    answer(4);
    checkEqual(s.finished, six, 'clean master handed to playback');
    checkEqual(s.OSInterface_calls.length, 6, 'no extra calls');
})();

//A single dirty variant advances immediately. Old replies must not affect a retry.
(function () {
    const s = makeSandbox();
    startProbe(s);
    const late = s.OSInterface_calls[0].args;
    const dirty = JSON.stringify({status: 200, responseText: '#EXT-X-CUE-OUT:30'});
    respondProbe(s, true);
    checkEqual(s.lastCall.url, 'https://gql.twitch.tv/gql', 'dirty variant hands off to the token retry');
    checkEqual(String(s.lastCall.args[2]).indexOf('"playerType":"embed"') !== -1, true, 'retry rotates to embed');
    s[late[5]](dirty, ...late.slice(6, 13));
    checkEqual(s.OSInterface_calls.length, 4, 'only one retry while fetching token');
    startProbe(s);
    s[late[5]](dirty, ...late.slice(6, 13));
    checkEqual(s.OSInterface_calls.length, 7, 'old hit cannot rotate new master');
    respondProbe(s, false);
    respondProbe(s, false);
    checkEqual(s.finished, undefined, 'old reply cannot count toward new master');
    respondProbe(s, false);
    checkEqual(s.finished, masterResult, 'retry completes normally');
})();

//The autoplay (360p) last resort is accepted without probing
(function () {
    const s = makeSandbox();
    s.PlayHLS_AdRetryStates['chk'] = {original: masterResult, attempt: 4, current: masterResult};
    checkEqual(startMainProbe(s), true, 'autoplay flow takes over the caller');
    checkEqual(s.lastCall, undefined, 'autoplay master is not probed');
    checkEqual(s.finished, masterResult, 'autoplay master handed to playback');
    checkEqual(s.timeouts.length, 1, 'quality restore scheduled');
})();

//A reload of the stream already playing (ad escape, quality restore) probes the autoplay
//session too, and keeps the current playback when it also serves ads: a new session mid break
//is all ads, with no live segment for the apk filter to freeze on
(function () {
    const s = makeSandbox();
    s.PlayHLS_AdKeepCurrentId = 'chk';
    s.PlayHLS_AdRetryStates['chk'] = {original: masterResult, attempt: 4, current: masterResult};
    checkEqual(startProbe(s), true, 'reload autoplay flow takes over the caller');
    checkEqual(s.lastCall.url, 'https://host/v1/playlist/v3.m3u8', 'reload probes the autoplay master');
    respondProbe(s, true);
    checkEqual(s.finished, undefined, 'autoplay with ads is not handed to playback on a reload');
    checkEqual(s.kept, 1, 'reload with ads everywhere keeps the current playback');
    checkEqual(s.timeouts.length, 0, 'no quality restore scheduled when nothing changed');
    checkEqual(s.PlayHLS_AdRetryStates['chk'], undefined, 'kept reload clears its retry state');
    checkEqual(s.PlayHLS_AdKeepCurrentId, 0, 'kept reload clears the keep id');
})();

//A reload whose autoplay session is clean switches to it and still restores the quality later
(function () {
    const s = makeSandbox();
    s.PlayHLS_AdKeepCurrentId = 'chk';
    s.PlayHLS_PlayerTypeByCheck['chk'] = 'autoplay';
    s.PlayHLS_AdRetryStates['chk'] = {original: masterResult, attempt: 4, current: masterResult};
    startMainProbe(s);
    respondProbe(s, false);
    respondProbe(s, false);
    respondProbe(s, false);
    checkEqual(s.finished, masterResult, 'clean autoplay master handed to playback on a reload');
    checkEqual(s.kept, 0, 'clean reload does not keep the old playback');
    checkEqual(s.timeouts.length, 1, 'quality restore scheduled after a clean autoplay switch');
})();

//A reload that finds a clean type before autoplay switches to it as before
(function () {
    const s = makeSandbox();
    s.PlayHLS_AdKeepCurrentId = 'chk';
    s.PlayHLS_AdRetryStates['chk'] = {original: masterResult, attempt: 1, current: masterResult};
    startProbe(s);
    respondProbe(s, false);
    respondProbe(s, false);
    respondProbe(s, false);
    checkEqual(s.finished, masterResult, 'clean embed master handed to playback on a reload');
    checkEqual(s.timeouts.length, 0, 'no quality restore for a full quality type');
})();

//A failed player type retry of a reload keeps the current playback instead of playing the
//original playlist, which had ads
(function () {
    const s = makeSandbox();
    s.PlayHLS_AdKeepCurrentId = 'chk';
    s.PlayHLS_AdRetryStates['chk'] = {original: masterResult, attempt: 1, current: masterResult};
    checkEqual(s.PlayHLS_AdRetryFinishOriginal('chk', '9', 'chk', 'testCallback'), true, 'failed reload retry is handled');
    checkEqual(s.finished, undefined, 'failed reload retry does not play the original');
    checkEqual(s.kept, 1, 'failed reload retry keeps the current playback');
})();

//A new open (no keep id, or another load's id) still plays the original after a failed retry
(function () {
    const s = makeSandbox();
    s.PlayHLS_AdKeepCurrentId = 'older';
    s.PlayHLS_AdRetryStates['chk'] = {original: masterResult, attempt: 1, current: masterResult};
    s.PlayHLS_AdRetryFinishOriginal('chk', '9', 'chk', 'testCallback');
    checkEqual(s.finished, masterResult, 'failed open retry plays the original');
    checkEqual(s.kept, 0, 'an open never keeps');
})();

//The quality restore is a keep reload, and a kept restore is tried again later instead of
//switching to a new session's preroll (seen on device: the restore landed on a preroll on
//every player type, played it and scheduled the next restore, so the ads repeated)
(function () {
    const s = makeSandbox();
    s.PlayHLS_AdMainAutoplay = true;
    s.PlayHLS_AdScheduleRestore();
    checkEqual(s.timeouts.length, 1, 'restore scheduled');
    checkEqual(s.delays[0], 30000, 'first restore try after 30s, a break is often over by then');
    s.timeouts.shift()();
    checkEqual(s.loads.length, 1, 'restore reloads the stream');
    checkEqual(s.loads[0].keep, true, 'restore reload keeps the current playback on ads');
    checkEqual(s.PlayHLS_AdRestoreLoadId, s.loads[0].id, 'restore load id recorded');

    const id = s.loads[0].id;
    s.PlayHLS_AdRetryStates[id] = {original: masterResult, attempt: 4, current: masterResult};
    s.PlayHLS_AdCheckOrRetry(masterResult, id, '1', 'chan', '9', 'testCallback');
    respondProbe(s, true);
    checkEqual(s.finished, undefined, 'restore with ads everywhere is not handed to playback');
    checkEqual(s.kept, 1, 'restore with ads everywhere keeps the current playback');
    checkEqual(s.timeouts.length, 1, 'kept restore is scheduled again');
    checkEqual(s.delays[1], 45000, 'a kept restore is tried again after 45s');
    checkEqual(s.PlayHLS_AdRestoreLoadId, 0, 'kept restore clears its load id');
})();

//An escape round that finds an ad free session while the picture still plays (the apk has the
//break buffered ahead) does not switch to it now: Play.js keeps the session for the freeze
//(Play_AdCleanKept answers true), the reload ends without touching the playback
(function () {
    const s = makeSandbox();
    s.cleanKept = [];
    s.Play_AdCleanKept = function (channel, type) {
        s.cleanKept.push([channel, type]);
        return true;
    };
    s.PlayHLS_AdKeepCurrentId = 'chk';
    s.PlayHLS_PlayerTypeByCheck['chk'] = 'embed';
    s.PlayHLS_AdRetryStates['chk'] = {original: masterResult, attempt: 1, current: masterResult};
    startProbe(s);
    respondProbe(s, false);
    respondProbe(s, false);
    respondProbe(s, false);
    checkEqual(s.finished, undefined, 'a kept clean session is not played right away');
    checkEqual(s.cleanKept.length, 1, 'the clean session is handed to Play.js');
    checkEqual(s.cleanKept[0][0], 'chan', 'kept for its channel');
    checkEqual(s.cleanKept[0][1], 'embed', 'kept with its player type');
    checkEqual(s.kept, 1, 'the current playback stays');
    checkEqual(s.timeouts.length, 0, 'nothing is scheduled for a kept escape');
    checkEqual(s.PlayHLS_AdRetryStates['chk'], undefined, 'kept reload clears its retry state');
    checkEqual(s.PlayHLS_AdKeepCurrentId, 0, 'kept reload clears the keep id');
})();

//Only an escape round keeps a session: a new open plays the clean session it found, and the
//quality restore the full quality one, also for a stream that is on 360p already
(function () {
    const s = makeSandbox();
    s.keptClean = 0;
    s.Play_AdCleanKept = function () {
        s.keptClean++;
        return true;
    };
    startProbe(s);
    respondProbe(s, false);
    respondProbe(s, false);
    respondProbe(s, false);
    checkEqual(s.finished, masterResult, 'a new open plays the clean session');
    checkEqual(s.keptClean, 0, 'a new open keeps nothing');

    const r = makeSandbox();
    r.PlayHLS_AdMainAutoplay = true;
    r.keptClean = 0;
    r.Play_AdCleanKept = function () {
        r.keptClean++;
        return true;
    };
    r.PlayHLS_AdKeepCurrentId = 'chk';
    r.PlayHLS_PlayerTypeByCheck['chk'] = 'site';
    r.PlayHLS_AdRetryStates['chk'] = {original: masterResult, attempt: 1, current: masterResult};
    r.PlayHLS_AdRestoreLoadId = 'chk';
    startMainProbe(r);
    respondProbe(r, false);
    respondProbe(r, false);
    respondProbe(r, false);
    checkEqual(r.finished, masterResult, 'the restore switches to the full quality session it found');
    checkEqual(r.PlayHLS_AdMainAutoplay, false, 'back at full quality');
    checkEqual(r.keptClean, 0, 'a quality restore keeps nothing');

    const f = makeSandbox();
    f.PlayHLS_AdMainAutoplay = true;
    f.keptClean = 0;
    f.Play_AdCleanKept = function () {
        f.keptClean++;
        return true;
    };
    f.PlayHLS_AdKeepCurrentId = 'chk';
    f.PlayHLS_PlayerTypeByCheck['chk'] = 'site';
    f.PlayHLS_AdRetryStates['chk'] = {original: masterResult, attempt: 1, current: masterResult};
    startMainProbe(f);
    respondProbe(f, false);
    respondProbe(f, false);
    respondProbe(f, false);
    checkEqual(f.finished, masterResult, 'a full quality session for a stream on 360p switches too');
    checkEqual(f.keptClean, 0, 'nothing is kept for a stream on 360p');
})();

//A reload of the stream already playing that fails before it has any playlist (no retry state yet)
//keeps the playback; the same failure of a new open is still reported
(function () {
    const token = (s, id, status) =>
        s.PlayHLS_GetTokenResult(JSON.stringify({status: status, responseText: ''}), id, '1', '0', 'chan', null, null, 'Play_loadDataResult');
    const playlist = (s, id, status) =>
        s.PlayHLS_PlayListUrlResult(JSON.stringify({status: status, responseText: '', checkResult: id}), id, '1', '0', 'chan', '0', null, 'Play_loadDataResult');

    for (const fail of [s => token(s, 1000, 0), s => token(s, 1000, 503), s => playlist(s, 1000, 0), s => playlist(s, 1000, 403), s => playlist(s, 1000, 404)]) {
        const s = makeSandbox();
        s.Play_loadData(false, true);
        fail(s);
        checkEqual(s.finished, undefined, 'a failed reload is not handed to playback');
        checkEqual(s.kept, 1, 'a failed reload keeps the current playback');
        checkEqual(s.PlayHLS_AdKeepCurrentId, 0, 'and is over');
        checkEqual(s.timeouts.length, 0, 'a failed escape schedules nothing');

        const open = makeSandbox();
        open.Play_loadData(false, false);
        fail(open);
        checkEqual(open.finished !== undefined, true, 'a failed open is reported');
        checkEqual(open.kept, 0, 'a failed open keeps nothing');
    }

    //The quality restore is tried again
    const r = makeSandbox();
    r.PlayHLS_AdMainAnon = true;
    r.Play_loadData(false, true);
    r.PlayHLS_AdRestoreLoadId = 1000;
    token(r, 1000, 0);
    checkEqual(r.kept, 1, 'a failed restore keeps the current playback');
    checkEqual(r.timeouts.length, 1, 'a failed restore is scheduled again');

    //Refused signed-out: remembered for the next rounds
    const a = makeSandbox();
    a.Play_loadData(false, true);
    a.PlayHLS_AnonByCheck[1000] = true;
    playlist(a, 1000, 403);
    checkEqual(a.PlayHLS_AnonRefusedChannel('chan', Date.now()), true, 'a refused signed-out session is remembered');

    //A token request slower than the next round answers for a load that was replaced
    const late = makeSandbox();
    late.Play_loadData(false, true);
    late.Play_loadData(false, true);
    token(late, 1000, 0);
    checkEqual(JSON.parse(late.finished).checkResult, 1000, 'a late failure carries the id of its replaced load, Play_loadDataResult drops it');
    checkEqual(late.PlayHLS_AdKeepCurrentId, 1001, 'the newer reload goes on');
})();

//The escape rounds reload as keep reloads (Play.js)
(function () {
    const play = fs.readFileSync('app/specific/Play.js', 'utf8');
    const body = play.slice(play.indexOf('function Play_AdBlockReload()'), play.indexOf('function Play_AdReloadKept()'));
    checkEqual(body.indexOf('Play_loadData(false, true);') !== -1, true, 'escape round reloads with keepCurrentOnAds');
    checkEqual(/PlayHLS_AdKeepCurrentId = keepCurrentOnAds \? Play_loadDataId : 0;/.test(play), true, 'Play_loadData sets or clears the keep id');
})();

//Stale or malformed probe results are ignored
(function () {
    const s = makeSandbox();
    startProbe(s);
    const before = s.OSInterface_calls.length;
    s.PlayHLS_AdProbeResult('{}', 'chk', '1', '0', 'chan', '0', '9', 'testCallback'); //slot 0
    s.PlayHLS_AdProbeResult('{}', 'chk', '1', '0', 'chan', 'x', '9', 'testCallback'); //not a number
    s.PlayHLS_AdProbeResult('{}', 'other', '1', '0', 'chan', '1', '9', 'testCallback'); //unknown flow
    checkEqual(s.OSInterface_calls.length, before, 'stale results trigger no follow-up request');
    checkEqual(s.finished, undefined, 'stale results never start playback');
})();

//A master without variant urls skips probing entirely
(function () {
    const s = makeSandbox();
    const noVariants = JSON.stringify({status: 200, responseText: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n', checkResult: 'x'});
    checkEqual(s.PlayHLS_AdCheckOrRetry(noVariants, 'chk2', '1', 'chan', '9', 'testCallback'), false, 'no variants: caller proceeds');
})();

//A finished ad stays at the head of the playlist for a while: the session counts as ad free once
//enough live segments follow Twitch's live marker
(function () {
    const s = makeSandbox();
    const stitched = '#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",DURATION=30.2\n';
    const source = value => '#EXT-X-DATERANGE:ID="source-1",CLASS="twitch-stream-source",X-TV-TWITCH-STREAM-SOURCE="' + value + '"\n';
    const segment = (title, count) => ('#EXTINF:2.000,' + title + '\nhttps://host/s.ts\n').repeat(count);
    const ad = stitched + source('DCM|1') + segment('DCM|1', 3);
    const ended = ad + source('live');

    checkEqual(s.PlayHLS_AdIsOver(ended + segment('live', 1)), false, 'one live segment behind the ad is not enough');
    checkEqual(s.PlayHLS_AdIsOver(ended + segment('live', 2)), true, 'two live segments behind the ad end it');
    checkEqual(s.PlayHLS_AdIsOver(ad + segment('live', 2)), false, 'no live marker, the ad is not over');
    checkEqual(s.PlayHLS_AdIsOver(source('live') + segment('live', 14) + stitched + source('DCM|1')), false, 'an ad declared behind the live is about to start');
    checkEqual(s.PlayHLS_AdIsOver(ended + segment('live', 5) + ad), false, 'the next ad of a break is not over');
    checkEqual(s.PlayHLS_AdIsOver('#EXT-X-CUE-OUT:30\n' + ended + segment('live', 5)), false, 'a cue bracket always counts as ads');

    s.PlayHLS_AdApkHasShield = () => true;
    s.Settings_Obj_default = () => 1;
    checkEqual(s.PlayHLS_AdIsOver(ended + segment('live', 3)), false, 'the ad shield starts past three live segments');
    checkEqual(s.PlayHLS_AdIsOver(ended + segment('live', 4)), true, 'four are enough for the ad shield');

    //Through the probe: the session is played instead of rotating the player type
    const p = makeSandbox();
    const one = JSON.stringify({status: 200, responseText: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://host/over.m3u8\n'});
    p.PlayHLS_AdCheckOrRetry(one, 'chkOver', '1', 'chan', '9', 'testCallback');
    const args = p.lastCall.args;
    p[args[5]](JSON.stringify({status: 200, responseText: '#EXTM3U\n' + ended + segment('live', 2)}), ...args.slice(6, 13));
    checkEqual(p.finished, one, 'a session whose ad is over is handed to playback');
})();

//A pure SCTE-35 pod (CUE-OUT bracket without any 'stitched' DATERANGE) counts as ads: the
//probe must rotate the player type instead of passing the playlist through as clean
(function () {
    const s = makeSandbox();
    const cueMaster = JSON.stringify({
        status: 200,
        responseText: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://host/cue.m3u8\n',
        checkResult: 'x'
    });
    checkEqual(s.PlayHLS_AdCheckOrRetry(cueMaster, 'chkCue', '1', 'chan', '9', 'testCallback'), true, 'cue flow: caller waits');
    const call = s.lastCall;
    assert.ok(call, 'probe request expected');
    s[call.args[5]](
        JSON.stringify({status: 200, responseText: '#EXTM3U\n#EXT-X-CUE-OUT:30\n#EXTINF:2.000,Amazon\nhttps://host/ad.ts\n'}),
        call.args[6],
        call.args[7],
        call.args[8],
        call.args[9],
        call.args[10],
        call.args[11],
        call.args[12]
    );
    checkEqual(s.lastCall.url, 'https://gql.twitch.tv/gql', 'pure CUE-OUT pod hands off to the token retry');
    checkEqual(String(s.lastCall.args[2]).indexOf('"playerType":"embed"') !== -1, true, 'CUE-OUT rotates to the embed player type');
    checkEqual(s.finished, undefined, 'CUE-OUT master was not handed to playback');
})();

//A master the probe finds ads in leaves the cache, so the next round mints a fresh session of
//that type, and the ladder skips the round's own type (an escape round started on embed)
(function () {
    const s = makeSandbox();
    const url = 'https://usher/embed.m3u8';
    const embedResult = JSON.stringify({status: 200, url: url, responseText: master, checkResult: 'x'});
    s.PlayHLS_CachePut('chan', 'embed', url, master, Date.now());
    s.PlayHLS_CachePut('chan', 'popout', 'https://usher/popout.m3u8', master, Date.now());
    s.PlayHLS_PlayerTypeByCheck['chk'] = 'embed';
    s.PlayHLS_AdCheckOrRetry(embedResult, 'chk', '1', 'chan', '9', 'testCallback');
    respondProbe(s, true);
    checkEqual(s.PlayHLS_CacheGet('chan', 'embed', Date.now()), null, 'ad session dropped from the cache');
    checkEqual(s.PlayHLS_AdRetryStates['chk'].attempt, 2, 'ladder skips the embed type already tried');
    checkEqual(s.logs[s.logs.length - 2], '[PlayHLS-Ad] retrying with the popout session', 'ladder goes on with popout');
    checkEqual(s.logs[s.logs.length - 1], '[PlayHLS-Ad] master cache hit for chan', 'a cached popout master is still served');
})();

//A newer master cached for the type meanwhile stays, only the probed one is dropped
(function () {
    const s = makeSandbox();
    s.PlayHLS_CachePut('chan', 'site', 'https://usher/newer.m3u8', master, Date.now());
    s.PlayHLS_PlayerTypeByCheck['chk'] = 'site';
    s.PlayHLS_AdCheckOrRetry(JSON.stringify({status: 200, url: 'https://usher/older.m3u8', responseText: master}), 'chk', '1', 'chan', '9', 'testCallback');
    respondProbe(s, true);
    checkEqual(s.PlayHLS_CacheGet('chan', 'site', Date.now()).url, 'https://usher/newer.m3u8', 'newer master kept');
    checkEqual(s.lastCall.url, 'https://gql.twitch.tv/gql', 'normal open still rotates to the embed mint');
})();

//The autoplay escape round's own session found clean plays at 360p: the quality restore is scheduled
(function () {
    const s = makeSandbox();
    s.PlayHLS_PlayerTypeByCheck['chk'] = 'autoplay';
    startMainProbe(s);
    respondProbe(s, false);
    respondProbe(s, false);
    respondProbe(s, false);
    checkEqual(s.finished, masterResult, 'clean autoplay session handed to playback');
    checkEqual(s.PlayHLS_AdRestoreScheduled, true, 'quality restore scheduled');
})();

//Every type of an escape round (started on autoplay) serving ads keeps the current playback
//after embed, popout and mobile_web, without minting autoplay a second time
(function () {
    const s = makeSandbox();
    s.PlayHLS_AdKeepCurrentId = 'chk';
    s.PlayHLS_PlayerTypeByCheck['chk'] = 'autoplay';
    startProbe(s);
    respondProbe(s, true);
    checkEqual(String(s.lastCall.args[2]).indexOf('"playerType":"embed"') !== -1, true, 'autoplay round tries embed next');
    s.PlayHLS_AdCheckOrRetry(masterResult, 'chk', '1', 'chan', '9', 'testCallback');
    respondProbe(s, true);
    checkEqual(String(s.lastCall.args[2]).indexOf('"playerType":"popout"') !== -1, true, 'then popout');
    s.PlayHLS_AdCheckOrRetry(masterResult, 'chk', '1', 'chan', '9', 'testCallback');
    respondProbe(s, true);
    checkEqual(String(s.lastCall.args[2]).indexOf('"playerType":"mobile_web"') !== -1, true, 'then mobile_web');
    s.PlayHLS_AdCheckOrRetry(masterResult, 'chk', '1', 'chan', '9', 'testCallback');
    respondProbe(s, true);
    checkEqual(s.kept, 1, 'kept the current playback instead of a second autoplay mint');
})();

//Walks a main player open through the whole ladder: every master answers ads=ladderAds[i]
function runMainLadder(s, ladderAds) {
    const results = [];
    for (let i = 0; i < ladderAds.length; i++) {
        const result = JSON.stringify({status: 200, url: 'https://usher/' + i + '.m3u8', responseText: master, checkResult: 'x'});
        results.push(result);
        if (i === 0) startMainProbe(s, result);
        else s.PlayHLS_AdCheckOrRetry(result, 'chk', '1', 'chan', '9', 'Play_loadDataResult');
        if (s.finished !== undefined) break;
        respondProbe(s, ladderAds[i]);
        if (!ladderAds[i]) {
            respondProbe(s, false);
            respondProbe(s, false);
        }
    }
    return results;
}

//APK 407+ holds prerolls: a new open with ads on every type probes autoplay too and, when it
//also has ads, starts the full quality session (the first one) to wait on its preroll
(function () {
    const s = makeSandbox();
    s.Main_IsOn_OSInterface = true;
    s.Main_IsOn_OSInterfaceVersion = '3.0.407';
    const results = runMainLadder(s, [true, true, true, true, true]);
    checkEqual(s.finished, results[0], 'full quality session started on its preroll');
    checkEqual(s.logs.indexOf('[PlayHLS-Ad] accepting the autoplay playlist without probing'), -1, 'autoplay was probed, not accepted');
    checkEqual(s.PlayHLS_AdMainAutoplay, false, 'main player is not on 360p');
    checkEqual(s.timeouts.length, 0, 'no quality restore needed');
})();

//APK 407+: a clean autoplay session at the ladder end still plays, with a quality restore
(function () {
    const s = makeSandbox();
    s.Main_IsOn_OSInterface = true;
    s.Main_IsOn_OSInterfaceVersion = '3.0.407';
    const results = runMainLadder(s, [true, true, true, true, false]);
    checkEqual(s.finished, results[4], 'clean autoplay session played');
    checkEqual(s.PlayHLS_AdMainAutoplay, true, 'main player is on 360p');
    checkEqual(s.timeouts.length, 1, 'quality restore scheduled');
})();

//APK 406 and older play prerolls: the autoplay session is still accepted without probing
(function () {
    const s = makeSandbox();
    s.Main_IsOn_OSInterface = true;
    s.Main_IsOn_OSInterfaceVersion = '3.0.406';
    const results = runMainLadder(s, [true, true, true, true, true]);
    checkEqual(s.finished, results[4], 'autoplay session accepted');
    checkEqual(s.logs.indexOf('[PlayHLS-Ad] accepting the autoplay playlist without probing') !== -1, true, 'accepted without probing');
})();

//A preview or other non main load never schedules the main player's quality restore
(function () {
    const s = makeSandbox();
    s.PlayHLS_AdRetryStates['chk'] = {original: masterResult, attempt: 4, current: masterResult};
    startProbe(s);
    checkEqual(s.finished, masterResult, 'preview autoplay accepted');
    checkEqual(s.timeouts.length, 0, 'no main quality restore for a preview');
})();

//A scheduled restore skips the reload once the main stream left 360p or changed channel
(function () {
    const s = makeSandbox();
    s.PlayHLS_AdMainAutoplay = true;
    s.PlayHLS_AdScheduleRestore();
    s.Play_data.data[6] = 'other';
    s.timeouts.shift()();
    checkEqual(s.loads.length, 0, 'no restore reload on another channel');

    s.Play_data.data[6] = 'chan';
    s.PlayHLS_AdScheduleRestore();
    s.PlayHLS_AdMainAutoplay = false;
    s.timeouts.shift()();
    checkEqual(s.loads.length, 0, 'no restore reload once back at full quality');
})();

/* Play.js escape requests: rounds, the post break afterglow, the per open reset. */
const playSource = fs.readFileSync('app/specific/Play.js', 'utf8');
const sessionHelperSource = ['PlayHLS_AdSessionAnon', 'PlayHLS_AdSessionPlayerType', 'PlayHLS_AdLadder']
    .map((name) => new RegExp('function ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n\\}').exec(source)[0])
    .join('\n');
function makePlaySandbox() {
    const p = {logs: [], loads: [], labels: []};
    p.Play_isOn = true;
    p.Play_data = {data: [0, 1, 2, 3, 4, 5, 'chan']};
    p.Play_isEndDialogVisible = function () {
        return false;
    };
    p.PlayHLS_AdFilterOn = function () {
        return true;
    };
    p.PlayHLS_AdLog = function (message) {
        p.logs.push(message);
    };
    p.Play_live_token = '{"playerType":"site"}';
    p.PlayHLS_AdRetryToken = null;
    p.Play_loadData = function (synchronous, keep) {
        p.loads.push({keep: keep, token: p.PlayHLS_AdRetryToken});
    };
    p.OSInterface_SetAdHoldLabel = function (position, text) {
        p.labels.push([position, text]);
    };
    p.STR_AD_IN_PROGRESS = 'Ads In Progress';
    p.Play_HideBufferDialog = function () {};
    p.Play_showBufferDialog = function () {
        p.spinner = (p.spinner || 0) + 1;
    };
    //The session helpers of PlayHLS.js, loaded from the real source so they cannot drift
    p.hasToken = false;
    p.AddUser_UserHasToken = function () {
        return p.hasToken;
    };
    p.PlayHLS_AdRetryAnon = false;
    //Early switch inputs: an apk before 411 by default, so a kept session waits for the freeze
    p.apk = 410;
    p.PlayHLS_AdApkNumber = function () {
        return p.apk;
    };
    p.settings = {ad_shield: 1, ad_shield_seconds: 9};
    p.Settings_Obj_default = function (key) {
        return p.settings[key];
    };
    p.timers = [];
    p.setTimeout = function (fn, ms) {
        p.timers.push({fn: fn, ms: ms, live: true});
        return p.timers.length;
    };
    p.clearTimeout = function (id) {
        if (p.timers[id - 1]) p.timers[id - 1].live = false;
    };
    vm.createContext(p);
    vm.runInContext(sessionHelperSource, p);
    vm.runInContext(playSource.slice(playSource.indexOf('var Play_AdBlockReloadLast'), playSource.indexOf('function Play_loadDataResult(')), p);
    return p;
}

//A request right after a hold ended is a leftover of that break and is ignored; during a
//hold, or once the afterglow is over, it runs a round
(function () {
    const p = makePlaySandbox();
    p.Play_AdHoldChanged(0, true);
    p.Play_AdBlockReload();
    checkEqual(p.loads.length, 1, 'escape round runs during a hold');
    checkEqual(p.spinner, undefined, 'no loading spinner over the held picture');

    p.Play_AdHoldChanged(0, false);
    p.Play_AdBlockReloadLast = 0;
    p.Play_AdBlockReload();
    checkEqual(p.loads.length, 1, 'request right after the hold ended is ignored');
    checkEqual(p.logs[p.logs.length - 1], 'ignoring an escape request, the ad break just ended', 'ignored request is logged');

    p.Play_AdHoldEndedAt -= 46000;
    p.Play_AdBlockReload();
    checkEqual(p.loads.length, 2, 'request after the afterglow runs a round');
})();

//A preview hold (position 4+) neither counts as a main hold nor starts the afterglow
(function () {
    const p = makePlaySandbox();
    p.Play_AdHoldChanged(4, true);
    p.Play_AdHoldChanged(4, false);
    checkEqual(p.Play_AdHoldEndedAt, 0, 'preview hold end ignored');
    checkEqual(p.Play_AdHoldActive(), false, 'preview hold is not a main hold');
})();

//An escape round found an ad free session while the picture still played (PlayHLS called
//Play_AdCleanKept): the freeze then switches to it at once, neither the round spacing nor the
//wait after an exhausted ladder holds the switch back
(function () {
    const p = makePlaySandbox();
    checkEqual(p.Play_AdCleanKept('chan', 'popout'), true, 'clean session kept while nothing is frozen');
    checkEqual(p.Play_AdCleanSession.type, 'popout', 'kept with its player type');
    checkEqual(p.loads.length, 0, 'keeping it switches nothing yet');
    p.Play_AdBlockReloadLast = new Date().getTime();
    p.Play_AdBlockReloadSuppressUntil = new Date().getTime() + 300000;

    p.Play_AdHoldChanged(0, true);
    checkEqual(p.loads.length, 1, 'the freeze switches to the kept session');
    checkEqual(p.loads[0].keep, true, 'the switch reloads with keepCurrentOnAds');
    checkEqual(String(p.loads[0].token).indexOf('"playerType":"popout"') !== -1, true, 'the switch asks for the kept player type');
    checkEqual(p.Play_AdCleanSession, null, 'the kept session is used up');
    checkEqual(p.labels[0][0], 0, 'the freeze is still reported');
    checkEqual(p.labels[0][1], 'Ads In Progress', 'and still labelled');

    p.Play_AdBlockReloadSuppressUntil = 0;
    p.Play_AdBlockReload();
    checkEqual(p.loads.length, 1, 'an escape request right after the switch waits for the round spacing');
})();

//A hold that ends because the stream switched to another session is no break that just ended:
//a request for the new session is not a leftover of the old one's
(function () {
    const p = makePlaySandbox();
    p.Play_data.playlist = '#EXTM3U\nhttps://host/a.m3u8?token=a\n';
    p.Play_AdHoldChanged(0, true);
    p.Play_data.playlist = '#EXTM3U\nhttps://host/a.m3u8?token=b\n';
    p.Play_AdHoldChanged(0, false);
    checkEqual(p.Play_AdHoldEndedAt, 0, 'a hold that ended on a session switch arms no afterglow');
    p.Play_AdBlockReload();
    checkEqual(p.loads.length, 1, 'a request for the new session runs a round at once');
})();

//The round spacing holds on one session only: the session an escape just switched to can meet
//a break of its own within seconds, a request for it runs a round at once
(function () {
    const p = makePlaySandbox();
    p.Play_data.playlist = '#EXTM3U\nhttps://host/a.m3u8?token=a\n';
    p.Play_AdHoldChanged(0, true);
    p.Play_AdBlockReload();
    checkEqual(p.loads.length, 1, 'round on the first session');
    checkEqual(p.logs[p.logs.length - 1], 'ad escape reload round 1 (embed)', 'the logged-out ladder starts on embed');

    p.Play_AdBlockReload();
    checkEqual(p.loads.length, 1, 'a request for the same session within the spacing waits');

    //The round switched the stream to another session
    p.Play_data.playlist = '#EXTM3U\nhttps://host/a.m3u8?token=b\n';
    p.Play_AdBlockReload();
    checkEqual(p.loads.length, 2, 'a request for the new session runs a round at once');
    checkEqual(p.logs[p.logs.length - 1], 'ad escape reload round 2 (popout)', 'and goes on with the ladder');
})();

//Nothing is kept while player 0 is frozen (a clean session then switches at once); a freeze of
//another player or of a preview does not count, the escape rounds reload player 0's stream
(function () {
    const p = makePlaySandbox();
    p.Play_AdHoldChanged(0, true);
    checkEqual(p.Play_AdCleanKept('chan', 'embed'), false, 'nothing is kept while player 0 is frozen');
    checkEqual(p.Play_AdCleanSession, null, 'no session kept');

    const q = makePlaySandbox();
    q.Play_AdHoldChanged(4, true);
    checkEqual(q.Play_AdCleanKept('chan', 'embed'), true, 'a preview freeze keeps nothing back');

    const r = makePlaySandbox();
    r.Play_AdHoldChanged(1, true);
    checkEqual(r.Play_AdCleanKept('chan', 'embed'), true, 'another player freezing keeps nothing back');
})();

//The switch to a kept session needs a fresh one of player 0's channel: the escape rounds reload
//that stream, another player's freeze says nothing about it
(function () {
    const p = makePlaySandbox();
    const now = new Date().getTime();
    p.Play_AdHoldChanged(1, true);
    checkEqual(p.loads.length, 0, 'a freeze without a kept session switches nothing');

    p.Play_AdCleanKept('chan', 'embed');
    p.Play_AdHoldChanged(2, true);
    checkEqual(p.loads.length, 0, "another player's freeze leaves the kept session alone");
    checkEqual(p.Play_AdCleanSession.type, 'embed', 'the kept session is still there');

    p.Play_AdCleanSession.at = now - p.Play_AdCleanSessionTtl - 1;
    p.Play_AdHoldChanged(0, true);
    checkEqual(p.loads.length, 0, 'an expired kept session is ignored');
    checkEqual(p.Play_AdCleanSession, null, 'an ignored kept session is dropped');

    p.Play_AdCleanKept('other', 'popout');
    p.Play_AdHoldChanged(0, true);
    checkEqual(p.loads.length, 0, 'a kept session of another channel is ignored');

    p.Play_AdHoldChanged(0, false);
    p.Play_AdCleanKept('chan', 'popout');
    p.Play_AdHoldChanged(0, true);
    checkEqual(p.loads.length, 1, 'a fresh kept session of the channel switches');

    const loadData = playSource.slice(playSource.indexOf('function Play_loadData('), playSource.indexOf('var Play_AdBlockReloadLast'));
    checkEqual(/Play_AdCleanSession = null;/.test(loadData), true, 'a fresh open forgets the kept session');
})();

//APK 411 keeps a known buffer ("Ad buffer length"): a kept session is switched to shortly before
//that buffer runs out instead of on the freeze; an older apk or the shield off still waits
(function () {
    const p = makePlaySandbox();
    p.Play_AdCleanKept('chan', 'popout');
    checkEqual(p.timers.length, 0, 'an older apk waits for the freeze');

    const q = makePlaySandbox();
    q.apk = 411;
    q.Play_AdCleanKept('chan', 'popout');
    checkEqual(q.timers.length, 1, 'APK 411 schedules the switch');
    checkEqual(q.timers[0].ms, 7000, 'ten seconds of buffer switch after seven');
    checkEqual(q.loads.length, 0, 'nothing switches before the timer');
    q.timers[0].fn();
    checkEqual(q.loads.length, 1, 'the timer switches to the kept session');
    checkEqual(String(q.loads[0].token).indexOf('"playerType":"popout"') !== -1, true, 'with its player type');
    checkEqual(q.logs[q.logs.length - 1], 'the buffer is running out, switching to the kept popout session', 'logged as an early switch');
    checkEqual(q.Play_AdCleanSession, null, 'the kept session is used up');
    checkEqual(q.Play_AdCleanKept('chan', 'popout'), false, 'the round of the early switch switches instead of keeping again');
    checkEqual(q.Play_AdCleanKept('chan', 'popout'), true, 'only that one round');
    q.Play_AdCleanSession = null;
    q.Play_AdCleanTimerStop();
    q.Play_AdHoldChanged(0, true);
    checkEqual(q.loads.length, 1, 'a freeze after the early switch switches nothing more');

    const r = makePlaySandbox();
    r.apk = 411;
    r.Play_AdCleanKept('chan', 'popout');
    r.Play_AdHoldChanged(0, true);
    checkEqual(r.loads.length, 1, 'a freeze before the timer switches at once');
    checkEqual(r.timers[0].live, false, 'and cancels the timer');

    const s2 = makePlaySandbox();
    s2.apk = 411;
    s2.settings.ad_shield = 0;
    s2.Play_AdCleanKept('chan', 'popout');
    checkEqual(s2.timers.length, 0, 'the shield off waits for the freeze');

    const u = makePlaySandbox();
    u.apk = 411;
    u.settings.ad_shield_seconds = 2;
    u.Play_AdCleanKept('chan', 'popout');
    checkEqual(u.timers.length, 0, 'a three second buffer has nothing to gain');

    const v = makePlaySandbox();
    v.apk = 411;
    v.Play_AdCleanKept('chan', 'popout');
    v.Play_AdCleanKept('chan', 'embed');
    checkEqual(v.timers[0].live, false, 'a newer kept session replaces the timer');
    checkEqual(v.timers[1].live, true, 'with its own');
})();

/* Signed-out sessions: a logged in user gets every ad break served, a token requested
 * without the login usually none, so the ladder tries those sessions right after the first one. */
const anonHeaders = JSON.stringify([['Client-ID', 'the-client-id']]);
const userHeaders = '[]';

//The ladder of a logged in user starts with the signed-out sessions, a logged out user only
//rotates the player types (the first session is signed-out already)
(function () {
    const s = makeSandbox();
    checkEqual(s.PlayHLS_AdLadder().join(','), 'embed,popout,mobile_web,autoplay', 'logged out ladder');
    checkEqual(s.PlayHLS_AdLadder().join(',').indexOf('anon-'), -1, 'no signed-out rungs without a login');
    s.hasToken = true;
    checkEqual(s.PlayHLS_AdLadder().join(','), 'anon-popout,anon-site,anon-mobile_web,embed,popout,mobile_web,autoplay', 'logged in ladder');
    checkEqual(s.PlayHLS_AdSessionAnon('anon-popout'), true, 'anon-popout is signed out');
    checkEqual(s.PlayHLS_AdSessionAnon('popout'), false, 'popout is signed in');
    checkEqual(s.PlayHLS_AdSessionPlayerType('anon-mobile_web'), 'mobile_web', 'the player type behind a signed-out session');
    checkEqual(s.PlayHLS_AdSessionPlayerType('embed'), 'embed', 'the player type of a signed-in session');
})();

//Walking the ladder of a logged in user: the signed-out rungs ask their token with the client
//id and no login, the signed-in ones as before, autoplay stays the last
(function () {
    const s = makeSandbox();
    s.hasToken = true;
    s.Main_IsOn_OSInterface = true;
    s.Main_IsOn_OSInterfaceVersion = '3.0.407';
    startMainProbe(s);
    respondProbe(s, true);
    const rungs = [
        ['popout', true],
        ['site', true],
        ['mobile_web', true],
        ['embed', false],
        ['popout', false],
        ['mobile_web', false],
        ['autoplay', false]
    ];
    for (let i = 0; i < rungs.length; i++) {
        checkEqual(String(s.lastCall.args[2]).indexOf('"playerType":"' + rungs[i][0] + '"') !== -1, true, 'rung ' + (i + 1) + ' asks for the ' + rungs[i][0] + ' player type');
        checkEqual(s.lastCall.args[4], rungs[i][1] ? anonHeaders : userHeaders, 'rung ' + (i + 1) + ' token request, signed out: ' + rungs[i][1]);
        s.PlayHLS_AdCheckOrRetry(masterResult, 'chk', '1', 'chan', '9', 'Play_loadDataResult');
        respondProbe(s, true);
    }
    checkEqual(s.finished, masterResult, 'ads everywhere: the full quality session is held on its preroll');
    checkEqual(s.PlayHLS_AdMainAnon, false, 'the main player is not on a signed-out session');
    checkEqual(s.timeouts.length, 0, 'nothing to restore');
})();

//A clean signed-out rung plays on a new open, is cached under its own session and schedules the
//switch back to the signed-in one (through the real playlist result handler, so Block ads is on)
(function () {
    const s = makeSandbox();
    s.hasToken = true;
    s.Main_IsOn_OSInterface = true;
    s.Main_IsOn_OSInterfaceVersion = '3.0.407';
    //Block ads on, as Settings_SetDefaults leaves it at runtime (the default then is the
    //0-based index of the stored value)
    s.Settings_value = {ad_filter: {values: ['no', 'yes'], defaultValue: 1}};
    s.Settings_Obj_default = function (key) {
        return s.Settings_value[key].defaultValue;
    };
    startMainProbe(s);
    respondProbe(s, true);
    const anonResult = JSON.stringify({status: 200, url: 'https://usher/anon.m3u8', responseText: master, checkResult: 'chk'});
    s.PlayHLS_PlayListUrlResult(anonResult, 'chk', '1', '0', 'chan', '0', '9', 'Play_loadDataResult');
    respondProbe(s, false);
    respondProbe(s, false);
    respondProbe(s, false);
    checkEqual(s.finished, anonResult, 'the signed-out session plays');
    checkEqual(s.PlayHLS_AdMainAnon, true, 'the main player is on a signed-out session');
    checkEqual(s.PlayHLS_AdMainAutoplay, false, 'at full quality');
    checkEqual(s.timeouts.length, 1, 'the switch back is scheduled');
    checkEqual(s.delays[0], 30000, 'first looked at after 30s');
    checkEqual(s.PlayHLS_SessionTypeByCheck('chk'), 'anon-popout', 'the load is known as the signed-out session');
    checkEqual(!!s.PlayHLS_CacheGet('chan', 'anon-popout', Date.now()), true, 'the master is cached under its signed-out session');
    checkEqual(s.PlayHLS_CacheGet('chan', 'site', Date.now()), null, 'not under the signed-in one, which had the ads');
})();

//A cached master is served to the session it was minted for: a signed-in load never starts
//from a signed-out master, nor the other way round
(function () {
    const s = makeSandbox();
    const url = 'https://usher/anon.m3u8';
    s.PlayHLS_CachePut('chan', 'anon-site', url, master, Date.now());
    checkEqual(s.PlayHLS_MasterCacheGetSynth('chan', 'chkS', null, 'testCallback', 'site', false), false, 'a signed-in load does not take the signed-out master');
    checkEqual(s.finished, undefined, 'nothing was served');
    checkEqual(s.PlayHLS_MasterCacheGetSynth('chan', 'chkA', null, 'testCallback', 'site', true), true, 'a signed-out load takes it');
    checkEqual(s.PlayHLS_SessionTypeByCheck('chkA'), 'anon-site', 'and is recorded as that session');
    checkEqual(s.PlayHLS_AnonByCheck['chkS'], undefined, 'the refused lookup recorded nothing');
    checkEqual(s.PlayHLS_PlayerTypeByCheck['chkS'], undefined, 'no player type either');
})();

//The switch back: the restore asks for the signed-in default session; while it still has ads
//the signed-out one stays and nothing else is minted, one clean look is confirmed before the
//second one switches
(function () {
    const s = makeSandbox();
    s.hasToken = true;
    s.PlayHLS_AdMainAnon = true;
    s.PlayHLS_AdScheduleRestore();
    checkEqual(s.delays[0], 30000, 'first look at the signed-in session after 30s');
    s.PlayHLS_AdRetryToken = '{"playerType":"popout"}';
    s.PlayHLS_AdRetryAnon = true;
    s.timeouts.shift()();
    checkEqual(s.loads.length, 1, 'the restore reloads the stream');
    checkEqual(s.PlayHLS_AdRetryToken, null, 'for the default session');
    checkEqual(s.PlayHLS_AdRetryAnon, false, 'signed in');

    let id = s.PlayHLS_AdRestoreLoadId;
    s.PlayHLS_AdCheckOrRetry(masterResult, id, '1', 'chan', '9', 'Play_loadDataResult');
    respondProbe(s, true);
    checkEqual(s.finished, undefined, 'the signed-in session still has ads: nothing switches');
    checkEqual(s.kept, 1, 'the signed-out session stays');
    checkEqual(s.PlayHLS_AdMainAnon, true, 'still on it');
    checkEqual(s.delays[1], 15000, 'looked at again after 15s');
    checkEqual(s.lastCall.url, 'https://host/v1/playlist/v3.m3u8', 'no other session is minted for the restore');

    s.timeouts.shift()();
    id = s.PlayHLS_AdRestoreLoadId;
    s.PlayHLS_AdCheckOrRetry(masterResult, id, '1', 'chan', '9', 'Play_loadDataResult');
    respondProbe(s, false);
    respondProbe(s, false);
    respondProbe(s, false);
    checkEqual(s.finished, undefined, 'one clean look does not switch yet');
    checkEqual(s.kept, 2, 'the signed-out session plays on');
    checkEqual(s.PlayHLS_AdRestoreCleanAt > 0, true, 'the clean look is remembered');
    checkEqual(s.delays[2], 8000, 'confirmed after 8s');

    s.timeouts.shift()();
    id = s.PlayHLS_AdRestoreLoadId;
    s.PlayHLS_AdCheckOrRetry(masterResult, id, '1', 'chan', '9', 'Play_loadDataResult');
    respondProbe(s, false);
    respondProbe(s, false);
    respondProbe(s, false);
    checkEqual(s.finished, masterResult, 'the second clean look switches back');
    checkEqual(s.PlayHLS_AdMainAnon, false, 'back on the signed-in session');
    checkEqual(s.PlayHLS_AdRestoreCleanAt, 0, 'the clean looks are forgotten');
})();

//A scheduled switch back does nothing once the main stream is on its signed-in session again
(function () {
    const s = makeSandbox();
    s.hasToken = true;
    s.PlayHLS_AdMainAnon = true;
    s.PlayHLS_AdScheduleRestore();
    s.PlayHLS_AdMainAnon = false;
    s.timeouts.shift()();
    checkEqual(s.loads.length, 0, 'no restore reload once back on the signed-in session');
})();

//Twitch refusing the signed-out session of a rung (a subscriber only stream) is one failed
//rung: the ladder goes on, and skips the channel's signed-out rungs for a while
(function () {
    const s = makeSandbox();
    s.hasToken = true;
    startProbe(s);
    respondProbe(s, true);
    checkEqual(s.PlayHLS_SessionTypeByCheck('chk'), 'anon-popout', 'the pending rung is the first signed-out rung');
    checkEqual(s.PlayHLS_AnonRungRefused('chk', 'chan', 'chk', '9', 'testCallback'), true, 'the refusal is handled by the ladder');
    checkEqual(String(s.lastCall.args[2]).indexOf('"playerType":"embed"') !== -1, true, "the channel's other signed-out rungs are skipped at once");
    checkEqual(s.lastCall.args[4], userHeaders, 'signed in again');
    checkEqual(
        s.logs.some((line) => line.indexOf('the signed-out session of chan was refused') !== -1),
        true,
        'the refusal is logged'
    );
    checkEqual(s.PlayHLS_AnonRefusedChannel('chan', Date.now()), true, 'the channel is remembered');
    checkEqual(s.PlayHLS_AnonRefusedChannel('other', Date.now()), false, 'only that channel');
})();

//The refusal arrives through the playlist result handler, and ends the ladder properly when
//no session is left: a new open then holds the full quality session like after any other
//exhausted ladder
(function () {
    const s = makeSandbox();
    s.hasToken = true;
    s.Main_IsOn_OSInterface = true;
    s.Main_IsOn_OSInterfaceVersion = '3.0.407';
    s.PlayHLS_AdRetryStates['chk'] = {original: masterResult, attempt: 0, current: masterResult};
    s.PlayHLS_AnonByCheck['chk'] = true;
    s.PlayHLS_PlayerTypeByCheck['chk'] = 'site';
    s.PlayHLS_PlayListUrlResult(JSON.stringify({status: 403, responseText: ''}), 'chk', '1', '0', 'chan', '0', '9', 'testCallback');
    checkEqual(String(s.lastCall.args[2]).indexOf('"playerType":"embed"') !== -1, true, 'the ladder goes on with the signed-in sessions');
    checkEqual(s.lastCall.args[4], userHeaders, 'signed in');
    checkEqual(s.finished, undefined, 'no error reaches playback');

    const last = makeSandbox();
    last.hasToken = true;
    last.Main_IsOn_OSInterface = true;
    last.Main_IsOn_OSInterfaceVersion = '3.0.407';
    last.PlayHLS_AnonRefuse('chan', Date.now());
    last.PlayHLS_AdRetryStates['chk'] = {
        original: masterResult,
        attempt: 0,
        current: masterResult,
        tried: {site: true, embed: true, popout: true, mobile_web: true, autoplay: true}
    };
    last.PlayHLS_AnonByCheck['chk'] = true;
    last.PlayHLS_PlayListUrlResult(JSON.stringify({status: 403, responseText: ''}), 'chk', '1', '0', 'chan', '0', '9', 'testCallback');
    checkEqual(last.finished, masterResult, 'nothing left to try: the full quality session is held on its preroll');
    checkEqual(last.OSInterface_calls.length, 0, 'no further request');

    const plain = makeSandbox();
    plain.PlayHLS_PlayListUrlResult(JSON.stringify({status: 403, responseText: ''}), 'chk', '1', '0', 'chan', '0', '9', 'testCallback');
    checkEqual(JSON.parse(plain.finished).status, 403, 'a refusal outside a ladder is the error it was');
    checkEqual(plain.PlayHLS_AnonRefusedChannel('chan', Date.now()), false, 'and remembers nothing');

    const old = makeSandbox();
    old.PlayHLS_AnonRefuse('chan', Date.now() - old.PlayHLS_AnonRefusedMs);
    checkEqual(old.PlayHLS_AnonRefusedChannel('chan', Date.now()), false, 'a refusal is forgotten after 5 minutes');
})();

//Play.js: the escape rounds walk the same ladder, a round on a signed-out session asks for a
//token without the login, and so does the switch to a kept signed-out session
(function () {
    const p = makePlaySandbox();
    p.hasToken = true;
    p.Play_AdHoldChanged(0, true);
    p.Play_AdBlockReload();
    checkEqual(p.logs[p.logs.length - 1], 'ad escape reload round 1 (anon-popout)', 'the first round tries the signed-out popout session');
    checkEqual(String(p.loads[0].token).indexOf('"playerType":"popout"') !== -1, true, 'of its player type');
    checkEqual(p.PlayHLS_AdRetryAnon, true, 'without the login');

    p.Play_AdBlockReloadLast -= 16000;
    p.Play_AdBlockReload();
    checkEqual(p.logs[p.logs.length - 1], 'ad escape reload round 2 (anon-site)', 'the second round the next one');

    //The picture plays again, a round keeps a signed-out session for the freeze to come
    p.Play_AdHoldChanged(0, false);
    checkEqual(p.Play_AdCleanKept('chan', 'anon-site'), true, 'kept while nothing is frozen');
    p.Play_AdHoldChanged(0, true);
    checkEqual(p.loads.length, 3, 'the freeze switches to the kept signed-out session');
    checkEqual(String(p.loads[2].token).indexOf('"playerType":"site"') !== -1, true, 'of the normal player type');
    checkEqual(p.PlayHLS_AdRetryAnon, true, 'without the login');
})();

//Exercise the real Play.js hold events and PlayHLS.js ladder together, with the bridge
//replying asynchronously and a controllable timeout queue.
function heldPlayer({preroll = false, signedIn = false, buffered = false} = {}) {
    const s = makeSandbox();
    vm.runInContext(playSource.slice(playSource.indexOf('var Play_AdBlockReloadLast'), playSource.indexOf('function Play_loadDataResult(')), s);
    const timers = new Map();
    s.Main_setTimeout = (fn, delay, old) => {
        timers.delete(old);
        timers.set(fn, delay);
        return fn;
    };
    s.Main_clearTimeout = id => timers.delete(id);
    s.tick = (delay = 3000) => {
        const entry = [...timers.entries()].find(pair => pair[1] === delay);
        assert.ok(entry, 'expected a ' + delay + 'ms timer');
        timers.delete(entry[0]);
        entry[0]();
    };
    s.timers = timers;
    s.Play_HideBufferDialog = s.OSInterface_SetAdHoldLabel = () => {};
    s.STR_AD_IN_PROGRESS = 'Ad';
    s.Play_data.playlist = 'current';
    s.Play_loadDataId = 123;
    s.Play_loadDataResult = result => {
        assert.strictEqual(JSON.parse(result).checkResult, s.Play_loadDataId);
        s.Play_data.playlist = JSON.parse(result).responseText;
        s.switches.push(JSON.parse(result).url);
    };
    s.switches = [];
    s.Main_IsOn_OSInterface = true;
    s.Main_IsOn_OSInterfaceVersion = '3.0.410';
    s.Settings_value = {};
    s.Settings_Obj_default = key => (key === 'ad_filter' ? 1 : 0);
    s.hasToken = signedIn;
    if (!preroll) {
        s.PlayHLS_AdKeepCurrentId = 123;
        if (!buffered) s.Play_AdHoldChanged(0, true);
    }
    const ladder = Array.from(s.PlayHLS_AdLadder());
    if (preroll) ladder.unshift('site');
    else {
        const first = ladder[0];
        s.PlayHLS_PlayerTypeByCheck[123] = s.PlayHLS_AdSessionPlayerType(first);
        s.PlayHLS_AnonByCheck[123] = s.PlayHLS_AdSessionAnon(first);
    }
    for (const type of ladder) {
        const text = master.replace(/host/g, type);
        const result = JSON.stringify({status: 200, url: type, responseText: text, checkResult: 123});
        s.PlayHLS_PlayListUrlResult(result, 123, '1', '0', 'chan', '0', null, 'Play_loadDataResult');
        respondProbe(s, true);
    }
    s.probes = () => s.OSInterface_calls.filter(c => c.args[7] === 'held' && !c.answered);
    return s;
}

function replyHeld(s, call, sequence, status = 200) {
    call.answered = true;
    const text = typeof sequence === 'string'
        ? sequence
        : '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:' + sequence + '\n' + '#EXTINF:2.000,live\nhttps://host/live.ts\n'.repeat(3);
    s[call.args[5]](JSON.stringify({status, responseText: text}), ...call.args.slice(6, 13));
}
const ad = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:88\n#EXT-X-CUE-OUT:30\n';

(function () {
    const s = heldPlayer({buffered: true});
    checkEqual(s.probes().length, 0, 'no extra traffic while buffered video plays');
    s.Play_AdHoldChanged(1, true);
    checkEqual(s.probes().length, 0, 'secondary player cannot start recovery');
    s.Play_AdHoldChanged(0, true);
    const initial = s.probes();
    checkEqual(initial.length, 3, 'three full-quality backups, no autoplay');
    checkEqual(initial.every(c => c.url.endsWith('/v3.m3u8') && c.args[1] === 3000), true, 'only the rejected quality, short timeout');
    const before = s.OSInterface_calls.length;
    replyHeld(s, initial[0], 10);
    replyHeld(s, initial[0], 11);
    replyHeld(s, initial[1], ad);
    replyHeld(s, initial[2], 0, 403);
    checkEqual(s.switches.length, 0, 'one clean look and a duplicate cannot unfreeze');
    s.tick();
    checkEqual(s.probes().length, 2, 'expired token dropped');
    for (const c of s.probes()) replyHeld(s, c, c.url.includes('embed') ? 10 : ad);
    checkEqual(s.switches.length, 0, 'unchanged media sequence is not confirmation');
    s.tick();
    const [embed, popout] = s.probes();
    replyHeld(s, embed, 11);
    const others = s.probes().filter(c => c !== popout);
    checkEqual(others.length, 2, 'validate both other qualities before switching');
    replyHeld(s, others[1], 500);
    checkEqual(s.switches.length, 0, 'no early commit');
    replyHeld(s, others[0], 501);
    checkEqual(s.switches.join(), 'embed', 'first fully clean backup wins');
    replyHeld(s, popout, 22);
    checkEqual(s.switches.length, 1, 'late replies cannot start playback twice');
    checkEqual(s.timers.size, 0, 'timers cancelled on success');
    checkEqual(s.OSInterface_calls.slice(before).every(c => c.args[7] === 'held'), true, 'no new token or master needed');
})();

(function () {
    const s = heldPlayer({preroll: true, signedIn: true});
    checkEqual(s.switches.join(), 'site', 'native player monitors the original preroll');
    s.Play_AdHoldChanged(0, true);
    s.Play_AdBlockReload();
    checkEqual(s.loads.length, 0, 'native preroll notification does not immediately repeat the entire ladder');
    checkEqual(s.probes().length, 3, 'bounded parallel checks when signed in');
    for (const c of s.probes()) replyHeld(s, c, ad);
    s.tick();
    checkEqual(s.probes().every(c => !c.url.includes('anon-')), true, 'rotate to remaining backups');
    for (const c of s.probes()) replyHeld(s, c, ad);
    s.tick();
    for (const c of s.probes()) replyHeld(s, c, c.url.includes('anon-popout') ? 80 : ad);
    s.tick();
    checkEqual(s.probes()[0].url.includes('anon-popout'), true, 'prioritize confirmation over rotation');
    for (const c of s.probes()) replyHeld(s, c, 81);
    for (const c of s.probes()) replyHeld(s, c, 82);
    checkEqual(s.switches.join(), 'site,anon-popout', 'switch on a recovered signed-out master');
    checkEqual(s.PlayHLS_AdMainAnon, true, 'signed-out recovery retains restore bookkeeping');
    checkEqual([...s.timers.values()].join(), '30000', 'only the normal signed-in restore remains');
})();

(function () {
    const s = heldPlayer();
    for (const c of s.probes()) replyHeld(s, c, 5);
    s.tick();
    for (const c of s.probes()) replyHeld(s, c, 6);
    while (s.probes().length) {
        checkEqual(s.probes().length <= 3, true, 'quality validation stays bounded');
        replyHeld(s, s.probes()[0], s.probes()[0].url.includes('/v2.') ? ad : 7);
    }
    checkEqual(s.switches.length, 0, 'another quality still in ads prevents a switch');
    s.tick();
    checkEqual(s.probes().every(c => c.url.endsWith('/v2.m3u8')), true, 'watch the quality still carrying ads');
    for (const c of s.probes()) replyHeld(s, c, 8);
    checkEqual(s.switches.length, 0, 'confirmation starts over after more ads');
    s.Play_AdHoldChanged(0, false);
    checkEqual(s.timers.size, 0, 'natural resume cancels further polling');
})();

for (const cancel of [
    s => s.Play_AdHoldChanged(0, false),
    s => s.Play_loadDataId++,
    s => s.Play_data.data[6] = 'other',
    s => s.Play_data.playlist = 'replacement',
    s => s.Play_isOn = false,
    s => s.Play_isEndDialogVisible = () => true,
    s => s.Settings_Obj_default = () => 0,
    s => s.use_proxy = true
]) {
    const s = heldPlayer();
    for (const c of s.probes()) replyHeld(s, c, 100);
    s.tick();
    replyHeld(s, s.probes()[0], 101);
    cancel(s);
    for (const c of s.probes()) replyHeld(s, c, 102);
    checkEqual(s.switches.length, 0, 'no stale switch after ' + cancel);
    checkEqual(s.timers.size, 0, 'no timer after ' + cancel);
}

(function () {
    const s = heldPlayer();
    const stale = s.probes();
    s.tick(7000);
    checkEqual(s.Play_AdRecheck, null, 'lost callbacks cannot keep recovery alive forever');
    for (const c of stale) replyHeld(s, c, 10);
    checkEqual(s.timers.size, 0, 'lost callbacks cannot restart polling');
    const q = heldPlayer({buffered: true});
    q.Play_AdRecheck.candidates.forEach(c => c.expires = 1);
    q.Play_AdHoldChanged(0, true);
    checkEqual(q.probes().length, 0, 'never use expired masters');
})();

(function () {
    const s = heldPlayer();
    const header = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:0\n';
    const segment = '#EXTINF:2.000,live\n#EXT-X-PROGRAM-DATE-TIME:2026-12-12T12:00:00Z\nsegment.ts\n';
    const live = header + segment.repeat(2);
    checkEqual(s.PlayHLS_AdLiveSequence(live), 0, 'sequence zero and segment metadata are valid');
    for (const invalid of [
        '<html>error</html>',
        '#EXTM3U\n' + segment.repeat(2),
        header + '#EXT-X-SCTE35-OUT:30\n' + segment.repeat(2),
        live + '#EXT-X-ENDLIST\n',
        live + '#EXTINF:2.0,live\n',
        live + '#EXTINF:2.0,DCM|123\nad.ts\n',
        live + '#EXT-X-DATERANGE:CLASS="twitch-stitched-ad"\n'
    ]) checkEqual(s.PlayHLS_AdLiveSequence(invalid), null, 'cannot resume from an invalid or interrupted window');
    s.Settings_Obj_default = () => 1;
    checkEqual(s.PlayHLS_AdLiveSequence(live), null, 'honor the longer startup window with Buffer through ads');
    checkEqual(s.PlayHLS_AdLiveSequence(live + segment.repeat(2)), 0, 'enough live segments to restart with the buffer');
})();

console.log(passed + ' ad probe checks passed');

/* Polls and channel point predictions (PlayVotes): event socket lifecycle, state from both sources, clock and spoiler
 * handling, the notice, and the player bar buttons and drawers through the real PlayerUI. Add --built for the bundle. */
const fs = require('fs'),
    assert = require('assert'),
    fixture = require('./player-votes-fixture');

const {makeWorld, emptyUser, prediction, poll, code} = fixture;
let checks = 0;

function check(value, label) {
    assert.ok(value, label);
    checks++;
}

function equal(value, expected, label) {
    assert.strictEqual(value, expected, label + ' (got ' + JSON.stringify(value) + ')');
    checks++;
}

/* Connection */
(function () {
    const w = makeWorld();
    w.s.PlayVotes_SetChannel('111');
    equal(w.sockets.length, 1, 'a live stream opens the event socket');
    w.socket().message({type: 'welcome', welcome: {}});
    equal(
        w
            .socket()
            .sent.map(item => item.subscribe.pubsub.topic)
            .join(),
        'predictions-channel-v1.111,polls.111',
        'both topics subscribed'
    );
    equal(w.http.length, 0, 'the current state is not asked for before the updates flow');
    w.socket().message({type: 'subscribeResponse', subscribeResponse: {result: 'ok'}});
    w.socket().message({type: 'subscribeResponse', subscribeResponse: {result: 'ok'}});
    equal(w.http.length, 1, 'the current state is asked for once');
    w.s.PlayVotes_SetChannel('111');
    equal(w.sockets.length, 1, 'a reload of the same stream keeps the connection');
    w.s.PlayVotes_SetChannel('222');
    check(w.sockets.length === 2 && w.sockets[0].closed, 'another channel replaces the connection');
    w.http[0].success({status: 200, responseText: JSON.stringify({data: {user: emptyUser()}})}, 0, w.http[0].checkResult);
    equal(w.s.PlayVotes_Balance, undefined, 'a late answer for the last channel is ignored');
    w.s.PlayVotes_Close();
    check(w.sockets[1].closed && w.timers.size === 0, 'leaving the stream closes the socket and leaves no timer');
})();

(function () {
    let w = makeWorld({settings: {player_predictions: 0, player_polls: 0}});
    w.s.PlayVotes_SetChannel('111');
    equal(w.sockets.length, 0, 'no connection with both settings off');
    w = makeWorld({settings: {player_predictions: 0}});
    w.s.PlayVotes_SetChannel('111');
    w.socket().message({type: 'welcome'});
    equal(
        w
            .socket()
            .sent.map(item => item.id)
            .join(),
        'polls.111',
        'a setting that is off is not subscribed'
    );
    w.socket().message({type: 'subscribeResponse', timestamp: w.stamp()});
    w.answer(
        emptyUser({
            activePredictionEvents: [
                {id: 'p', title: 't', status: 'ACTIVE', createdAt: w.stamp(), predictionWindowSeconds: 60, outcomes: [], self: null}
            ]
        })
    );
    equal(w.s.PlayVotes_Items.prediction, null, 'a setting that is off ignores what the channel has on');
    for (const state of ['Play_MultiEnable', 'PlayExtra_PicturePicture', 'PlayVod_isOn', 'PlayClip_isOn']) {
        w = makeWorld();
        w.s[state] = true;
        w.s.PlayVotes_SetChannel('111');
        equal(w.sockets.length, 0, 'no connection with ' + state);
    }
})();

(function () {
    const w = makeWorld().start();
    w.socket().close();
    w.advance(3000);
    equal(w.sockets.length, 2, 'a dropped connection is opened again');
    w.advance(44000);
    equal(w.sockets.length, 2, 'the new connection gets its time');
    w.advance(1000 + 6000);
    equal(w.sockets.length, 3, 'a silent connection is replaced');
    for (let i = 0; i < 6; i++) {
        w.socket().close();
        w.advance(20000);
    }
    check(!w.s.PlayVotes_Active, 'it stops after five failures in a row');
    const count = w.sockets.length;
    w.advance(600000);
    equal(w.sockets.length, count, 'and stays stopped');
    w.s.PlayVotes_SetChannel('111');
    equal(w.sockets.length, count + 1, 'the next stream start tries again');
})();

(function () {
    const w = makeWorld().start();
    w.s.Play_data.data[14] = '222';
    w.socket().message({type: 'keepalive'});
    equal(w.s.PlayVotes_ChannelId, '222', 'a main stream swapped without a load is followed');
})();

/* Notice */
(function () {
    const w = makeWorld().start();
    w.push(prediction(w));
    equal(w.toasts.length, 1, 'a new prediction shows a notice');
    equal(w.toasts[0].text, 'Prediction: Will it $& work? (02:00 left)', 'the notice has the question as written and the time left');
    equal(w.toasts[0].key, 'player_predictions', 'the notice follows its own setting');
    w.push(prediction(w));
    w.s.PlayVotes_Close();
    w.start(
        emptyUser({
            activePredictionEvents: [
                {id: 'p1', title: 't', status: 'ACTIVE', createdAt: w.stamp(), predictionWindowSeconds: 60, outcomes: [], self: null}
            ]
        })
    );
    equal(w.toasts.length, 1, 'the same prediction is announced once, also after coming back');
    w.push(poll());
    equal(w.toasts[1].text, 'Poll: Next game? (01:00 left)', 'a new poll shows a notice');
})();

(function () {
    let w = makeWorld({settings: {player_predictions: 2}}).start();
    w.push(prediction(w));
    check(w.toasts.length === 0 && w.s.PlayVotes_Items.prediction, 'the option without a notice still follows the prediction');
    w = makeWorld().start();
    w.push(prediction(w, {prediction_window_seconds: 10}));
    equal(w.toasts.length, 0, 'no notice with too little time left');
    w = makeWorld().start();
    w.s.Main_isStopped = true;
    w.push(prediction(w));
    equal(w.toasts.length, 0, 'no notice with the app in the background');
    w = makeWorld().start();
    w.push(prediction(w, {channel_id: '999'}));
    equal(w.s.PlayVotes_Items.prediction, null, 'another channel is ignored');
})();

/* Clock: the TV can be seconds or minutes off */
(function () {
    const w = makeWorld().start(),
        skew = 240000;
    w.push(prediction(w, {created_at: w.stamp(skew)}), skew);
    equal(w.s.PlayVotes_StatusText(w.s.PlayVotes_Items.prediction), 'Time left: 02:00', 'the time left counts on the server clock');
    const offset = w.s.PlayVotes_ClockOffset;
    w.socket().message({type: 'keepalive', timestamp: w.stamp(skew - 400)});
    equal(w.s.PlayVotes_ClockOffset, offset, 'network delay does not move the clock');
    w.socket().message({type: 'keepalive', timestamp: 'nonsense'});
    equal(w.s.PlayVotes_ClockOffset, offset, 'an unreadable time does not move the clock');
})();

/* End of a prediction: the result waits for the picture */
(function () {
    const w = makeWorld().start();
    const status = () => w.s.PlayVotes_StatusText(w.s.PlayVotes_Items.prediction);
    w.keepAlive = ms => {
        for (let left = ms; left > 0; left -= 15000) {
            w.advance(Math.min(left, 15000));
            w.socket().message({type: 'keepalive'});
        }
    };
    w.push(prediction(w));
    check(w.latencyAsked > 0, 'the stream delay is asked for ahead of the result');
    w.keepAlive(120000);
    equal(status(), 'Closed. Waiting for the result.', 'past its time it reads as closed');
    w.push(prediction(w, {status: 'LOCKED', created_at: w.stamp(-120000)}));
    w.s.ChatLive_Latency[0] = 20000;
    w.push(prediction(w, {status: 'RESOLVE_PENDING', winning_outcome_id: 'o2'}));
    w.push(prediction(w, {status: 'RESOLVED', winning_outcome_id: 'o2'}));
    w.advance(19000);
    equal(status(), 'Closed. Waiting for the result.', 'the result is held while the picture is behind');
    w.push(prediction(w, {status: 'LOCKED'}));
    w.advance(1000);
    equal(status(), 'Result: No', 'the result shows once the picture got there');
    w.keepAlive(120000);
    equal(w.s.PlayVotes_Items.prediction, null, 'a finished prediction goes away');
    w.push(prediction(w, {status: 'RESOLVED', winning_outcome_id: 'o2'}));
    equal(w.s.PlayVotes_Items.prediction, null, 'the end of one that is not on screen shows nothing');
})();

(function () {
    const w = makeWorld().start();
    w.push(prediction(w));
    w.push(prediction(w, {status: 'RESOLVED', winning_outcome_id: 'o1'}));
    w.advance(5000);
    w.push(prediction(w, {id: 'p2', title: 'Next one'}));
    w.advance(40000);
    equal(w.s.PlayVotes_Items.prediction.id, 'p2', 'a held result does not replace the next prediction');
    w.push(prediction(w, {status: 'LOCKED'}));
    equal(w.s.PlayVotes_Items.prediction.id, 'p2', 'a late update of the last one does not either');
    w.push(prediction(w, {id: 'p2', status: 'CANCELED'}));
    equal(w.s.PlayVotes_StatusText(w.s.PlayVotes_Items.prediction), 'Canceled. Points were refunded.', 'a canceled one says so at once');
})();

(function () {
    const w = makeWorld().start();
    w.push(poll());
    w.push(poll({status: 'COMPLETED', remaining_duration_milliseconds: 0}));
    equal(w.s.PlayVotes_StatusText(w.s.PlayVotes_Items.poll), 'The poll has ended.', 'a finished poll shows its result at once');
    w.push(poll({status: 'ARCHIVED'}));
    equal(w.s.PlayVotes_Items.poll, null, 'an archived poll goes away');
    w.push(poll({poll_id: 'v2'}));
    for (let i = 0; i < 13; i++) {
        w.socket().message({type: 'keepalive'});
        w.advance(15000);
    }
    equal(w.s.PlayVotes_Items.poll, null, 'a poll whose end was never received goes away too');
})();

/* What was missed while the connection was down */
(function () {
    const w = makeWorld().start();
    w.push(prediction(w));
    w.advance(1000);
    w.s.PlayVotes_Load();
    w.answer(emptyUser());
    equal(w.s.PlayVotes_Items.prediction, null, 'one that ended while disconnected is removed');
    w.s.PlayVotes_Load();
    w.advance(10);
    w.push(prediction(w, {id: 'p3'}));
    w.answer(emptyUser());
    equal(w.s.PlayVotes_Items.prediction.id, 'p3', 'one newer than the answer stays');
})();

/* Player bar and drawer */
(function () {
    const w = makeWorld().start(),
        s = w.s,
        focused = () => s.PlayerUI_Frame().entries[s.PlayerUI_Frame().index];
    s.PlayerUI_Show(1);
    equal(w.bar(), 'pause,chat,quality,layout,more,channels', 'nothing on, no extra button');
    for (let i = 0; i < 4; i++) s.PlayerUI_Handle({keyCode: s.KEY_RIGHT});
    equal(focused(), 'more', 'focus on More');
    w.push(prediction(w));
    equal(w.bar(), 'pause,chat,quality,layout,prediction,more,channels', 'the button joins the open bar');
    equal(focused(), 'more', 'the focus stays on the same button');
    equal(w.dom.focused.id, 'player-ui-bar-5', 'and so does the DOM focus');
    w.push(poll());
    equal(w.bar(), 'pause,chat,quality,layout,prediction,poll,more,channels', 'a poll and a prediction can both be on');
    s.PlayerUI_Handle({keyCode: s.KEY_LEFT});
    s.PlayerUI_Handle({keyCode: s.KEY_LEFT});
    const asked = w.http.length;
    s.PlayerUI_Handle({keyCode: s.KEY_ENTER});
    equal(s.PlayerUI_Frame().group, 'prediction', 'OK opens the drawer');
    equal(w.http.length, asked + 1, 'opening it refreshes the points');
    equal(w.text('player-ui-title'), 'Prediction', 'drawer title');
    equal(w.text('player-ui-info-title'), 'Will it $& work?', 'the question is shown');
    equal(w.text('player-ui-info-status'), 'Time left: 02:00', 'the time left is shown');
    equal(w.text('player-ui-info-points'), 'Your points: 1,250', "the viewer's points are shown");
    equal(w.row(0), '75% | Yes | Points: 3K · People: 12 · Pays 1:1.33', 'choice with its share, totals and return');
    equal(w.row(1), '25% | No | Points: 1K · People: 5 · Pays 1:4.00', 'second choice');
    check(w.dom.get('player-ui-drawer').className.includes('player-ui-has-info'), 'the drawer makes room for the question');

    s.PlayerUI_Handle({keyCode: s.KEY_DOWN});
    equal(w.dom.focused.id, 'player-ui-vote-1', 'Down moves to the next choice');
    const row = w.dom.get('player-ui-vote-1'),
        created = w.stamp();
    w.advance(1000);
    equal(w.text('player-ui-info-status'), 'Time left: 01:59', 'the countdown runs');
    const changed = prediction(w, {created_at: created});
    changed.event.outcomes[1].total_points = 3000;
    w.push(changed);
    equal(w.row(1), '50% | No | Points: 3K · People: 5 · Pays 1:2.00', 'new totals show');
    check(w.dom.get('player-ui-vote-1') === row, 'without rebuilding the rows');
    s.PlayerUI_Handle({keyCode: s.KEY_LEFT});
    equal(s.PlayerUI_State.frames.length, 2, 'Left has no use here and is harmless');

    s.PlayVotes_Clear('poll');
    equal(s.PlayerUI_State.frames[0].entries[s.PlayerUI_State.frames[0].index], 'prediction', 'the open drawer keeps its bar button');
    w.push(prediction(w, {status: 'CANCELED'}));
    equal(w.text('player-ui-info-status'), 'Canceled. Points were refunded.', 'the open drawer follows the end');
    s.PlayVotes_Clear('prediction');
    equal(s.PlayerUI_State.frames.length, 1, 'the drawer closes when it is gone');
    equal(w.bar(), 'pause,chat,quality,layout,more,channels', 'and its button goes with it');
    w.advance(1000);
    check(![...w.timers.values()].some(timer => timer.every), 'the countdown stops with the drawer');
})();

(function () {
    const w = makeWorld().start(),
        s = w.s;
    w.push(poll());
    s.PlayerUI_Show(1);
    s.PlayerUI_ActivateBar(4);
    equal(s.PlayerUI_Frame().group, 'poll', 'the poll drawer opens');
    equal(w.row(0), '75% | 1. Deadlock | Votes: 30', 'more than two choices are numbered');
    equal(w.row(2), '0% | 3. Chess | Votes: 0', 'a choice without votes');
    equal(w.text('player-ui-info-points'), '', 'a free vote shows no points');
    s.PlayerUI_ActivateBar(3);
    equal(s.PlayerUI_Frame().group, 'layout', 'a bar button clicked behind an open drawer opens its own drawer');
    equal(w.dom.get('player-ui-drawer').className.includes('player-ui-has-info'), false, 'other drawers have no question block');
    s.PlayExtra_PicturePicture = true;
    equal(s.PlayVotes_BarGroups().length, 0, 'no button in picture in picture');
})();

/* The viewer's points and own choice */
(function () {
    let w = makeWorld().start(
        emptyUser({
            self: {communityPoints: {balance: 0}},
            lockedPredictionEvents: [
                {
                    id: 'p1',
                    title: 'Q',
                    status: 'LOCKED',
                    createdAt: '2026-12-16T00:50:00.123456789Z',
                    predictionWindowSeconds: 60,
                    winningOutcome: null,
                    outcomes: [
                        {id: 'o1', title: 'Yes', totalUsers: 1, totalPoints: 10},
                        {id: 'o2', title: 'No', totalUsers: 0, totalPoints: 0}
                    ],
                    self: {prediction: {points: 10, outcome: {id: 'o1'}}}
                }
            ]
        })
    );
    const item = w.s.PlayVotes_Items.prediction;
    equal(w.toasts.length, 0, 'a closed prediction is not announced');
    equal(w.s.PlayVotes_BalanceText(), 'Your points: 0', 'an empty balance is shown, not hidden');
    equal(w.s.PlayVotes_DetailText(item, item.choices[0], 10), 'Points: 10 · People: 1 · Pays 1:1.00 · Your bet: 10', 'own bet is marked');
    equal(w.s.PlayVotes_DetailText(item, item.choices[1], 10), 'Points: 0 · People: 0', 'no return shown without any points on it');
    w.s.PlayVotes_Apply(w.s.PlayVotes_ParsePrediction(prediction(w, {status: 'LOCKED'}).event));
    equal(w.s.PlayVotes_Items.prediction.mine.points, 10, 'socket updates, which never carry it, keep the own bet');
    w = makeWorld();
    equal(w.s.PlayVotes_BalanceText(), 'Your points: …', 'points not known yet');
    w.start(emptyUser({self: {communityPoints: null}}));
    equal(w.s.PlayVotes_BalanceText(), 'You have no points on this channel', 'a channel without points');
    w = makeWorld({signedIn: false}).start();
    equal(w.s.PlayVotes_BalanceText(), 'Sign in to see your points', 'signed out');
})();

/* Wiring */
const play = fs.readFileSync('app/specific/Play.js', 'utf8'),
    settings = fs.readFileSync('app/specific/Settings.js', 'utf8'),
    index = fs.readFileSync('app/index.html', 'utf8'),
    declared = fs.readFileSync('app/languages/0_Strings.js', 'utf8'),
    english = fs.readFileSync('app/languages/en_US.js', 'utf8');
check(
    /PlayRaid_SetChannel\(Play_data\.data\[14\]\);\s*PlayVotes_SetChannel\(Play_data\.data\[14\]\);/.test(play),
    'a stream start follows its channel'
);
check(/PlayRaid_Close\(\);\s*PlayVotes_Close\(\);/.test(play), 'leaving the stream stops it');
for (const key of ['player_predictions', 'player_polls']) {
    check(new RegExp(key + ": \\{\\s*values: \\['no', 'yes', 'no notice'\\],\\s*defaultValue: 2").test(settings), key + ' is on by default');
    check(
        new RegExp("Settings_Content\\(\\s*'" + key + "',\\s*\\[STR_NO, STR_YES, STR_VOTES_NO_NOTICE\\]").test(settings),
        key + ' is in the Settings panel'
    );
}
check(index.includes('src="specific/PlayVotes.js"') && index.includes('id="player-ui-info"'), 'the page has the script and the question block');
for (const name of new Set((code + settings).match(/\bSTR_VOTES_\w+/g))) {
    check(new RegExp('\\b' + name + ',').test(declared), name + ' is declared');
    check(new RegExp('\\b' + name + ' =').test(english), name + ' has its English text');
}

console.log(checks + ' poll and prediction checks passed');

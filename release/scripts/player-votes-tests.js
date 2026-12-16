/* Polls and channel point predictions (PlayVotes): event socket lifecycle, state from both sources, clock and spoiler
 * handling, the countdown in the corner, and the player bar buttons and drawers through the real PlayerUI. Add --built for the bundle. */
const fs = require('fs'),
    assert = require('assert'),
    UglifyJS = require('uglify-js'),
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
})();

//Without a network for a while
(function () {
    const w = makeWorld().start(),
        s = w.s,
        fail = seconds => {
            const count = w.sockets.length;
            w.socket().close();
            w.advance(seconds * 1000 - 1);
            equal(w.sockets.length, count, 'no new try before ' + seconds + ' seconds');
            w.advance(1);
            equal(w.sockets.length, count + 1, 'but then');
        };
    w.push(prediction(w, {prediction_window_seconds: 600}));
    for (let i = 1; i <= 5; i++) fail(i * 3);
    check(s.PlayVotes_Items.prediction, 'a short outage leaves the prediction alone');
    fail(18);
    equal(s.PlayVotes_Items.prediction, null, 'after five failures in a row it goes, its result could never come');
    for (let i = 7; i <= 20; i++) fail(i * 3);
    fail(60);
    fail(60);

    w.socket().message({type: 'welcome'});
    w.socket().message({type: 'subscribeResponse'});
    w.answer(
        emptyUser({
            activePredictionEvents: [
                {id: 'p1', title: 't', status: 'ACTIVE', createdAt: w.stamp(), predictionWindowSeconds: 60, outcomes: [], self: null}
            ]
        })
    );
    equal(s.PlayVotes_Items.prediction.id, 'p1', 'once the network is back so is what is on');
    w.keepAlive(15000);
    fail(3);

    w.socket().close();
    const count = w.sockets.length;
    s.PlayVotes_SetChannel('111');
    equal(w.sockets.length, count + 1, 'a reload of the stream does not wait for the next try');
    w.advance(40000);
    equal(w.sockets.length, count + 1, 'which then does not replace the new connection');
    s.PlayVotes_SetChannel('111');
    equal(w.sockets.length, count + 1, 'and a reload while it connects leaves it alone');

    w.socket().close();
    s.PlayVotes_Close();
    w.advance(600000);
    equal(w.sockets.length, count + 1, 'no more tries after leaving the stream');
})();

//A server that takes the connection and drops it again
for (const messages of [['welcome'], ['welcome', 'subscribeResponse']]) {
    const w = makeWorld();
    w.s.PlayVotes_SetChannel('111');
    for (let time = 0; time < 1800; time++) {
        if (!w.socket().closed) {
            messages.forEach(type => w.socket().message({type}));
            w.socket().close();
        }
        w.advance(1000);
    }
    check(w.sockets.length < 45, 'closed right after ' + messages.join(' and ') + ', it is not tried at full speed for half an hour');
}

(function () {
    const w = makeWorld().start();
    w.s.Play_data.data[14] = '222';
    w.socket().message({type: 'keepalive'});
    equal(w.s.PlayVotes_ChannelId, '222', 'a main stream swapped without a load is followed');
})();

/* Countdown in the corner: the time left to take part */
(function () {
    const w = makeWorld().start(),
        s = w.s;
    equal(w.countdown('prediction') + w.countdown('poll'), '', 'nothing on, nothing in the corner');
    w.push(prediction(w));
    equal(w.countdown('prediction'), 'Prediction open · 02:00', 'a new prediction counts down in the corner');
    w.advance(1000);
    equal(w.countdown('prediction'), 'Prediction open · 01:59', 'every second');
    w.push(poll());
    equal(w.countdown('poll'), 'Poll open · 01:00', 'a poll has its own line');
    equal(w.countdown('prediction'), 'Prediction open · 01:59', 'next to the one of the prediction');
    s.Play_MultiEnable = true;
    w.advance(1000);
    equal(w.countdown('prediction') + w.countdown('poll'), '', 'none in multistream');
    s.Play_MultiEnable = false;
    w.advance(1000);
    equal(w.countdown('poll'), 'Poll open · 00:58', 'back after it');
    w.keepAlive(60000);
    equal(w.countdown('poll'), '', 'the poll line goes when its time is up');
    w.push(prediction(w, {status: 'LOCKED'}));
    equal(w.countdown('prediction'), '', 'a prediction closed early loses it at once');
    s.PlayVotes_Close();
    equal(w.timers.size, 0, 'no timer left after leaving the stream');
})();

(function () {
    let w = makeWorld({settings: {player_predictions: 2}}).start();
    w.push(prediction(w));
    check(w.countdown('prediction') === '' && w.s.PlayVotes_Items.prediction, 'the option without the countdown still follows the prediction');
    w = makeWorld().start();
    w.push(prediction(w, {channel_id: '999'}));
    equal(w.s.PlayVotes_Items.prediction, null, 'another channel is ignored');
    w.push(prediction(w));
    w.s.PlayVotes_Items.prediction.mine = {choice: 'o1', points: 10};
    w.s.PlayVotes_Changed();
    equal(w.countdown('prediction'), '', 'no countdown once the viewer took part');
    w.push(prediction(w));
    equal(w.countdown('prediction'), '', 'nor after an update');
})();

//Looking at it is enough to clear it, each part on its own
(function () {
    const w = makeWorld().start(),
        s = w.s,
        created = w.stamp();
    w.push(prediction(w));
    s.PlayerUI_Show(1);
    check(w.countdown('prediction'), 'the player menu alone does not clear it');
    s.PlayerUI_ActivateBar(4);
    equal(w.countdown('prediction'), '', 'opening the drawer does');
    w.press('RETURN');
    w.press('RETURN');
    w.push(prediction(w, {created_at: created}));
    w.advance(2000);
    equal(w.countdown('prediction'), '', 'and it stays away after Back without a bet');
    w.push(prediction(w, {id: 'p2'}));
    equal(w.countdown('prediction'), 'Prediction open · 02:00', 'the next prediction has its own');
})();

/* Then the time left to see how it ended, for the viewer who took part */
(function () {
    const w = makeWorld().start(),
        s = w.s,
        bet = () => {
            s.PlayVotes_Items.prediction.mine = {choice: 'o1', points: 10};
        };
    w.push(prediction(w));
    s.PlayerUI_Show(1);
    s.PlayerUI_ActivateBar(4);
    bet();
    s.PlayerUI_State.frames = [];
    w.push(prediction(w, {status: 'RESOLVED', winning_outcome_id: 'o1'}));
    w.advance(14000);
    equal(w.countdown('prediction') + w.countdown('prediction-result'), '', 'no hint of the result before the picture gets there');
    w.advance(1000);
    equal(w.countdown('prediction-result'), 'Prediction result · 02:00', 'then the time left to see it, also after looking at the choices');
    w.keepAlive(60000);
    equal(w.countdown('prediction-result'), 'Prediction result · 01:00', 'counting down');
    w.push(prediction(w, {id: 'p2'}));
    equal(w.countdown('prediction'), 'Prediction open · 02:00', 'a new prediction has its own line');
    equal(w.countdown('prediction-result'), 'Prediction result · 01:00', 'and leaves the result of the one before in place');
    s.PlayerUI_Show(1);
    s.PlayerUI_ActivateBar(4);
    equal(w.countdown('prediction'), '', 'the drawer clears the one it is about');
    w.advance(1000);
    equal(w.countdown('prediction-result'), '', 'and the result once its row was on screen');
    s.PlayerUI_State.frames = [];

    w.push(prediction(w, {id: 'p3'}));
    bet();
    w.push(prediction(w, {id: 'p3', status: 'CANCELED'}));
    equal(w.countdown('prediction-result'), 'Prediction result · 02:00', 'a canceled bet is worth a look too');
    w.keepAlive(120000);
    equal(w.countdown('prediction-result'), '', 'for as long as it is kept');

    w.push(prediction(w, {id: 'p4'}));
    w.push(prediction(w, {id: 'p4', status: 'RESOLVED', winning_outcome_id: 'o1'}));
    w.advance(15000);
    check(w.countdown('prediction-result') === '' && s.PlayVotes_Result('prediction').id === 'p4', 'no result countdown without a bet');

    w.push(poll());
    s.PlayVotes_Items.poll.mine = {choice: 'c1', points: 0};
    w.push(poll({status: 'COMPLETED'}));
    equal(w.countdown('poll-result'), 'Poll result · 02:00', 'a poll the viewer voted in has one');
    s.PlayerUI_Show(1);
    s.PlayerUI_ActivateBar(5);
    equal(s.PlayerUI_Frame().group + w.countdown('poll-result'), 'poll', 'opening it clears it');
})();

//The next one opens while the result of the one before is still on its way to the picture, and its choices fill the drawer
(function () {
    const w = makeWorld().start(),
        s = w.s,
        result = () => w.countdown('prediction-result');
    w.push(prediction(w));
    s.PlayVotes_Items.prediction.mine = {choice: 'o1', points: 590};
    w.push(prediction(w, {status: 'RESOLVED', winning_outcome_id: 'o2'}));
    w.advance(5000);
    w.push(prediction(w, {id: 'p2', title: 'Next one'}));
    equal(w.countdown('prediction') + result(), 'Prediction open · 02:00', 'the next one is on before the picture gets to the result');
    w.advance(10000);
    equal(w.countdown('prediction') + ' | ' + result(), 'Prediction open · 01:50 | Prediction result · 02:00', 'then both count down');
    s.PlayVotes_Result('prediction').mine.result = 'LOSE';

    const list = w.dom.get('player-ui-scroll');
    s.PlayerUI_Show(1);
    Object.assign(list, {clientHeight: 380, scrollHeight: 500});
    s.PlayerUI_ActivateBar(4);
    w.advance(3000);
    equal(w.row(2), ' | Last result: No | You lost your bet · Will it $& work? · Your bet: 590 (Yes)', 'its row says how the bet ended');
    equal(w.countdown('prediction') + result(), 'Prediction result · 01:57', 'a result below the edge of the drawer was not seen');
    s.PlayVotes_Items.prediction.mine = {choice: 'o1', points: 70};
    s.PlayVotes_Changed();
    s.PlayerUI_State.frames = [];
    w.advance(1000);
    equal(w.countdown('prediction') + result(), 'Prediction result · 01:56', 'so it is still there after a bet on the next one');

    s.PlayerUI_Show(1);
    s.PlayerUI_ActivateBar(4);
    w.press('DOWN');
    w.press('DOWN');
    list.scrollTop = 120;
    s.PlayerUI_ScrollHints();
    w.advance(1000);
    equal(result(), '', 'and goes once the viewer scrolled down to it');
})();

//An open drawer already shows the result when it comes in
(function () {
    const w = makeWorld().start(),
        s = w.s;
    w.push(prediction(w));
    s.PlayerUI_Show(1);
    s.PlayerUI_ActivateBar(4);
    s.PlayVotes_Items.prediction.mine = {choice: 'o1', points: 10};
    w.push(prediction(w, {status: 'RESOLVED', winning_outcome_id: 'o1'}));
    w.advance(15000);
    check(
        w.text('player-ui-info-status') === 'Result: Yes' && w.countdown('prediction-result') === '',
        'no countdown for a result already on screen'
    );
})();

/* Where it is: the corner of the picture */
(function () {
    const place = (state, chat) => {
            const w = makeWorld({chat: Boolean(chat)}).start();
            Object.assign(w.s, state);
            if (chat) w.s.Play_chat_container.style = chat;
            w.push(prediction(w));
            const style = w.dom.get('player-votes-countdown').style;
            return [style.left, style.right, style.bottom].join();
        },
        side = (position, size) => ({Play_isFullScreen: false, Play_FullScreenPosition: position, Play_FullScreenSize: size}),
        bottomLeft = {left: '0.2%', top: '51.8%', height: '48%'};
    equal(place({}), '0%,auto,0%', 'bottom left in full screen');
    equal(place({Play_AdHeld: {0: true}}), '0%,auto,6.5%', 'above the label of an ad break');
    equal(place({Play_AdHeld: {0: true}, screen: {height: 360}}).slice(0, 11), '0%,auto,9.7', 'which takes more of a 720p screen');
    equal(place({Play_AdHeld: {4: true}}), '0%,auto,0%', 'the break of a preview does not move it');
    equal(place(side(1, 3)), '0%,auto,12.5%', 'chat on the right: the corner of the smaller picture');
    equal(place(side(0, 6)), '40%,auto,20%', 'chat on the left: next to it');
    equal(place({}, bottomLeft), 'auto,0,0%', 'a chat over that corner moves it to the right one');
    equal(place({Play_AdHeld: {0: true}}, bottomLeft), 'auto,0,0%', 'where there is no ad label');
    equal(place({}, {left: '0.2%', top: '0.2%', height: '48%'}), '0%,auto,0%', 'a chat in the top corner does not');
    equal(place({}, {left: '75.1%', top: '51.8%', height: '48%'}), '0%,auto,0%', 'nor one on the right');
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
    const status = () => w.s.PlayVotes_StatusText(w.s.PlayVotes_Item('prediction'));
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
    w.keepAlive(119000);
    equal(status(), 'Result: No', 'the result stays for two minutes by default');
    w.keepAlive(1000);
    equal(w.s.PlayVotes_Item('prediction'), null, 'then it goes away');
    w.push(prediction(w, {status: 'RESOLVED', winning_outcome_id: 'o2'}));
    equal(w.s.PlayVotes_Item('prediction'), null, 'the end of one that is not on screen shows nothing');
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
    equal(w.s.PlayVotes_StatusText(w.s.PlayVotes_Item('poll')), 'The poll has ended.', 'a finished poll shows its result at once');
    w.push(poll({status: 'ARCHIVED'}));
    check(w.s.PlayVotes_Item('poll'), 'a finished poll stays after Twitch archives it');
    w.push(poll({status: 'MODERATED'}));
    equal(w.s.PlayVotes_Item('poll'), null, 'a poll a moderator deleted does not');
    w.push(poll({poll_id: 'v2'}));
    w.push(poll({poll_id: 'v2', status: 'ARCHIVED'}));
    equal(w.s.PlayVotes_StatusText(w.s.PlayVotes_Item('poll')), 'The poll has ended.', 'one ended and archived in one go keeps its result');
    w.push(poll({poll_id: 'v3'}));
    w.keepAlive(60000 + 29000);
    equal(w.s.PlayVotes_Items.poll.id, 'v3', 'the end of a poll is waited for');
    w.keepAlive(1000);
    check(!w.s.PlayVotes_Items.poll && w.s.PlayVotes_Result('poll').id === 'v3', 'a poll whose end was never received ends by itself');
    w.keepAlive(120000);
    equal(w.s.PlayVotes_Item('poll'), null, 'and goes away like the others');
})();

/* How long a result stays: the setting, the next one, another channel */
(function () {
    [2, 5, 10, 30, 60].forEach((minutes, option) => {
        const w = makeWorld({settings: {player_votes_keep: option}}).start();
        w.push(poll());
        w.push(poll({status: 'COMPLETED'}));
        w.keepAlive(minutes * 60000 - 1000);
        check(w.s.PlayVotes_Item('poll'), minutes + ' minutes: still there just before');
        w.keepAlive(1000);
        equal(w.s.PlayVotes_Item('poll'), null, minutes + ' minutes: gone after');
    });
})();

(function () {
    const w = makeWorld({settings: {player_votes_keep: 3}}).start(),
        s = w.s;
    w.push(prediction(w));
    s.PlayVotes_Items.prediction.mine = {choice: 'o1', points: 1500};
    w.push(prediction(w, {status: 'RESOLVED', winning_outcome_id: 'o2'}));
    w.advance(5000);
    w.push(prediction(w, {id: 'p2', title: 'Next one'}));
    s.PlayerUI_Show(1);
    s.PlayerUI_ActivateBar(4);
    equal(s.PlayerUI_Frame().entries.length, 2, 'no last result while the picture is still behind');
    w.advance(10000);
    equal(w.text('player-ui-info-title'), 'Next one', 'the next prediction keeps the drawer');
    equal(w.row(2), ' | Last result: No | Will it $& work? · Your bet: 1,500 (Yes)', 'the last result joins below its choices');
    w.press('DOWN');
    w.press('DOWN');
    equal(w.dom.focused.id, 'player-ui-vote-2', 'and can be reached');
    w.push(prediction(w, {id: 'p2', title: 'Next one', status: 'CANCELED'}));
    w.keepAlive(120000);
    equal(w.text('player-ui-info-status'), 'Canceled. Points were refunded.', 'a canceled one stays while it is open');
    equal(s.PlayerUI_Frame().entries.length, 3, 'with the last result still below');
    w.press('RETURN');
    s.PlayerUI_ActivateBar(4);
    equal(w.text('player-ui-info-title'), 'Will it $& work?', 'opened again, the last result is back');
    equal(w.text('player-ui-info-status'), 'Result: No', 'as a result');
    equal(s.PlayerUI_Frame().entries.length, 2, 'without itself below');
})();

/* An open drawer keeps what is being read */
(function () {
    const w = makeWorld().start(),
        s = w.s,
        bar = 'pause,chat,quality,layout,more,channels',
        status = () => w.text('player-ui-info-status');
    w.push(prediction(w));
    w.push(prediction(w, {status: 'RESOLVED', winning_outcome_id: 'o2'}));
    w.advance(15000);
    w.keepAlive(115000);
    s.PlayerUI_Show(1);
    s.PlayerUI_ActivateBar(4);
    equal(status(), 'Result: No', 'opened five seconds before its time is up');
    w.press('DOWN');
    w.keepAlive(600000);
    equal(status(), 'Result: No', 'the result stays for as long as the drawer is open');
    equal(w.dom.focused.id, 'player-ui-vote-1', 'on the same choice');
    equal(w.bar(), bar.replace('more', 'prediction,more'), 'and so does its button');

    w.push(prediction(w, {id: 'p2', title: 'Next one'}));
    equal(w.countdown('prediction'), 'Prediction open · 02:00', 'the next one has its countdown');
    check(w.text('player-ui-info-title') === 'Will it $& work?' && status() === 'Result: No', 'but does not take the place of the result being read');
    w.push(prediction(w, {id: 'p2', title: 'Next one', status: 'RESOLVED', winning_outcome_id: 'o1'}));
    w.advance(15000);
    check(status() === 'Result: No' && s.PlayerUI_Frame().entries.length === 2, 'nor does its result');
    w.press('RETURN');
    s.PlayerUI_ActivateBar(4);
    equal(w.text('player-ui-info-title'), 'Next one', 'opened again, it shows the newest');
    w.keepAlive(300000);
    w.press('RETURN');
    equal(w.bar(), bar, 'closed past its time, the button goes');
    equal(s.PlayVotes_Item('prediction'), null, 'and the result with it');
})();

(function () {
    const w = makeWorld().start(),
        s = w.s;
    w.push(poll());
    w.push(poll({status: 'COMPLETED'}));
    w.push(poll({poll_id: 'v2', remaining_duration_milliseconds: 1800000}));
    s.PlayerUI_Show(1);
    s.PlayerUI_ActivateBar(4);
    equal(s.PlayerUI_Frame().entries.length, 4, 'a poll with the last result below');
    w.keepAlive(300000);
    equal(w.row(3), ' | Last result: Deadlock | Next game?', 'the last result stays with the open drawer');
    w.press('RETURN');
    s.PlayerUI_ActivateBar(4);
    equal(s.PlayerUI_Frame().entries.length, 3, 'and is gone when it is opened again');

    w.push(poll({poll_id: 'v2', status: 'COMPLETED'}));
    w.push(poll({poll_id: 'v2', status: 'MODERATED'}));
    equal(s.PlayerUI_State.frames.length, 1, 'a poll a moderator deleted closes the drawer');

    w.push(prediction(w));
    s.PlayerUI_ActivateBar(4);
    w.push(prediction(w, {status: 'CANCELED'}));
    w.push(prediction(w, {id: 'p2', title: 'Corrected'}));
    equal(w.text('player-ui-info-title'), 'Corrected', 'a canceled one makes room for the next');
    w.push(prediction(w, {id: 'p2', title: 'Corrected', status: 'RESOLVED', winning_outcome_id: 'o1'}));
    w.advance(15000);
    equal(w.text('player-ui-info-status'), 'Result: Yes', 'whose result shows like any other');
    s.PlayVotes_Close();
    equal(s.PlayerUI_State.frames.length, 1, 'leaving the channel closes the drawer');
})();

(function () {
    const w = makeWorld({settings: {player_votes_keep: 1}}).start();
    w.push(poll());
    w.push(
        poll({
            status: 'COMPLETED',
            choices: [
                {choice_id: 'a', title: 'A', votes: {total: 5}},
                {choice_id: 'b', title: 'B', votes: {total: 5}}
            ]
        })
    );
    w.push(poll({poll_id: 'v2'}));
    w.s.PlayerUI_Show(1);
    w.s.PlayerUI_ActivateBar(4);
    equal(w.row(3), ' | Last result: A / B | Next game?', 'a tied poll names every winner');
    w.push(poll({poll_id: 'v2', status: 'COMPLETED'}));
    w.s.PlayVotes_SetChannel('222');
    equal(w.s.PlayVotes_Item('poll'), null, 'another channel has its own results');
    w.s.PlayVotes_SetChannel('111');
    equal(w.s.PlayVotes_Item('poll').id, 'v2', 'back on the channel the result is still there');
    w.s.PlayVotes_Close();
    w.advance(300000);
    w.s.PlayVotes_SetChannel('111');
    equal(w.s.PlayVotes_Item('poll'), null, 'but not past its time');
})();

/* A prediction settled while the viewer was not there comes from the channel's history */
(function () {
    const history = (w, endedAgo, extra) => ({
        edges: [
            {
                node: Object.assign(
                    {
                        id: 'h1',
                        title: 'Old one',
                        status: 'RESOLVED',
                        createdAt: w.stamp(-endedAgo - 600000),
                        endedAt: w.stamp(-endedAgo),
                        predictionWindowSeconds: 60,
                        winningOutcome: {id: 'o1'},
                        outcomes: [
                            {id: 'o1', title: 'Yes', totalUsers: 1, totalPoints: 10},
                            {id: 'o2', title: 'No', totalUsers: 1, totalPoints: 30}
                        ],
                        self: {prediction: {points: 10, pointsWon: 1330, result: 'WIN', outcome: {id: 'o1'}}}
                    },
                    extra
                )
            }
        ]
    });
    const join = (endedAgo, options, extra) => {
        const w = makeWorld(options);
        return w.start(emptyUser({resolvedPredictionEvents: history(w, endedAgo, extra)}));
    };

    let w = join(60000);
    const item = w.s.PlayVotes_Item('prediction');
    equal(w.s.PlayVotes_StatusText(item), 'Result: Yes', 'a recent result is there on arrival');
    equal(w.s.PlayVotes_OutcomeText(item), 'You won 1,330 points · ', 'with what the bet paid');
    check(w.s.PlayVotes_DetailText(item, item.choices[0], 40).endsWith('Your bet: 10'), "with the viewer's bet");
    equal(w.countdown('prediction-result'), 'Prediction result · 01:15', 'and the time left to see it');
    w.keepAlive(60000 + 15000);
    equal(w.s.PlayVotes_Item('prediction'), null, 'its time counts from its end, not from the arrival');
    equal(join(600000).s.PlayVotes_Item('prediction'), null, 'an older one than the setting is not shown');
    check(join(600000, {settings: {player_votes_keep: 4}}).s.PlayVotes_Item('prediction'), 'unless the setting says so');
    equal(join(60000, {settings: {player_predictions: 0}}).s.PlayVotes_Item('prediction'), null, 'nor with predictions off');
    equal(join(60000, null, {status: 'RESOLVE_PENDING'}).s.PlayVotes_Item('prediction'), null, 'nor before it is final');

    w = join(5000);
    equal(w.s.PlayVotes_Item('prediction'), null, 'one settled seconds ago waits for the picture too');
    w.advance(10000);
    equal(w.s.PlayVotes_Item('prediction').id, 'h1', 'then it shows');

    //Its end was missed while disconnected
    w = makeWorld().start();
    w.push(prediction(w));
    w.advance(1000);
    w.s.PlayVotes_Load();
    w.answer(emptyUser({resolvedPredictionEvents: history(w, 0, {id: 'p1', title: 'Will it $& work?'})}));
    check(w.s.PlayVotes_Items.prediction, 'the missed end of the one on screen is held like any other');
    w.advance(15000);
    equal(w.s.PlayVotes_StatusText(w.s.PlayVotes_Item('prediction')), 'Result: Yes', 'then its result shows');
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
    equal(s.PlayerUI_State.frames.length, 2, 'which stays until the drawer is closed');
    w.press('RETURN');
    equal(s.PlayerUI_State.frames.length, 1, 'Back closes it');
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
    equal(w.countdown('prediction'), '', 'a closed prediction has no countdown');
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

//Every place that ends live playback: leaving it, a VOD, a rewind, the search, an intent
(function () {
    const closes = /PlayRaid_Close\(\);\s*PlayVotes_Close\(\);/;
    let places = 0;

    check(
        /function Play_ClearPlay\(clearChat\) \{[^}]*if \(clearChat\) \{[^}]*PlayRaid_Close\(\);\s*PlayVotes_Close\(\);/.test(play),
        'closing the player stops it'
    );

    for (const file of fs.readdirSync('app/specific').filter(name => name.endsWith('.js'))) {
        const source = fs.readFileSync('app/specific/' + file, 'utf8'),
            walker = new UglifyJS.TreeWalker(node => {
                if (!(node instanceof UglifyJS.AST_Assign) || node.left.name !== 'Play_isOn' || !(node.right instanceof UglifyJS.AST_False)) return;

                const around = walker.find_parent(UglifyJS.AST_Lambda),
                    body = source.slice(around.start.pos, around.end.endpos);
                check(
                    closes.test(body) || /Play_ClearPlay\((true|closePlayer)\)/.test(body),
                    file + ':' + node.start.line + ' leaves live playback and stops it'
                );
                places++;
            });
        UglifyJS.parse(source).walk(walker);
    }

    equal(places, 5, 'all the places were looked at');
})();
check(
    /player_votes_keep: \{[^}]*values: \['2', '5', '10', '30', '60'\],\s*defaultValue: 1/.test(settings) &&
        /Settings_Content\(\s*'player_votes_keep',/.test(settings),
    'the time results stay is in the Settings panel, two minutes by default'
);
for (const key of ['player_predictions', 'player_polls']) {
    check(new RegExp(key + ": \\{\\s*values: \\['no', 'yes', 'no countdown'\\],\\s*defaultValue: 2").test(settings), key + ' is on by default');
    check(
        new RegExp("Settings_Content\\(\\s*'" + key + "',\\s*\\[STR_NO, STR_YES, STR_VOTES_NO_COUNTDOWN\\]").test(settings),
        key + ' is in the Settings panel'
    );
}
check(index.includes('src="specific/PlayVotes.js"') && index.includes('id="player-ui-info"'), 'the page has the script and the question block');
check(
    index.indexOf('id="user_feed"') < index.indexOf('id="player-votes-countdown"') &&
        index.indexOf('id="player-ui-paused"') < index.indexOf('id="player-votes-countdown"') &&
        ['poll-result', 'poll', 'prediction-result', 'prediction'].every(type => index.includes('id="player-votes-countdown-' + type + '"')),
    'and the countdown after the feed and the paused badge, which its styles look back at'
);
for (const name of new Set((code + settings).match(/\bSTR_VOTES_\w+/g))) {
    check(new RegExp('\\b' + name + ',').test(declared), name + ' is declared');
    check(new RegExp('\\b' + name + ' =').test(english), name + ' has its English text');
}

console.log(checks + ' poll and prediction checks passed');

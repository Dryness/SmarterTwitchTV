/*
 * Copyright (c) 2017–present YofarDev
 *
 * This file is part of SmarterPurpleTV <https://github.com/YofarDev/SmarterPurpleTV>
 *
 * SmarterPurpleTV is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * SmarterTwitchTV is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with SmarterTwitchTV.  If not, see <https://github.com/fgl27/SmartTwitchTV/blob/master/LICENSE>.
 *
 */

//Polls and channel point predictions of the live stream being watched: a countdown in the corner of the picture, a button
//in the player bar while it is on, and a drawer with the choices, the totals, the time left and the viewer's points.
//Twitch's official API only gives these to the broadcaster. This uses the site's event socket (Hermes) and GraphQL API,
//both undocumented: they may change without notice, and any failure here is silent and only hides the feature.

var PlayVotes_Types = ['prediction', 'poll'];
//0 = off, 1 = on, 2 = on without the countdown
var PlayVotes_SettingKeys = {prediction: 'player_predictions', poll: 'player_polls'};
var PlayVotes_TopicNames = {prediction: 'predictions-channel-v1.', poll: 'polls.'};

var PlayVotes_Socket = null;
var PlayVotes_Active = false;
var PlayVotes_ChannelId = null;
var PlayVotes_Topics = '';
var PlayVotes_RetryId = null;
var PlayVotes_Retries = 0;
var PlayVotes_MaxRetryMs = 60000;
var PlayVotes_WatchdogId = null;
//The server announces a keepalive every 15 seconds, no message for three of them means a dead connection
var PlayVotes_SilenceMs = 45000;
var PlayVotes_LoadOnSubscribe = false;
//Bumped on every channel change, so a late answer for the last channel is ignored
var PlayVotes_Generation = 0;
var PlayVotes_LoadStartedAt = 0;

//TV clocks drift by seconds, which matters in a one minute window: count against the time in the server's messages
var PlayVotes_ClockOffset = 0;

//The poll and the prediction on now, Twitch allows one of each per channel
var PlayVotes_Items = {prediction: null, poll: null};
var PlayVotes_ClearIds = {prediction: null, poll: null};
//The last finished ones by channel id, {prediction, poll}. They outlive the visit: Twitch gives viewers no finished polls
var PlayVotes_Results = {};
var PlayVotes_ResultId = null;
var PlayVotes_ExpireId = null;
var PlayVotes_CountdownId = null;
//undefined = not known yet, null = this channel has no points or nobody is signed in
var PlayVotes_Balance;
var PlayVotes_TickId = null;

//How long a result can be viewed, the options of the player_votes_keep setting
var PlayVotes_KeepMinutes = [2, 5, 10, 30, 60];
//A canceled one has no result, it only stays long enough to be noticed
var PlayVotes_CanceledMs = 120000;
//The wait for the message that a poll is over, once its time is up
var PlayVotes_PollEndMs = 30000;
//How far the picture is behind the streamer when the player can't tell
var PlayVotes_DefaultHoldMs = 15000;
var PlayVotes_MaxHoldMs = 120000;

var PlayVotes_PredictionFields =
    '{ id title status createdAt endedAt predictionWindowSeconds winningOutcome { id } outcomes { id title totalUsers totalPoints } ' +
    'self { prediction { points pointsWon result outcome { id } } } }';
var PlayVotes_PollFields =
    '{ id title status remainingDurationMilliseconds choices { id title votes { total } } self { voter { choices { pollChoice { id } } } } }';

function PlayVotes_Setting(type) {
    return Settings_Obj_default(PlayVotes_SettingKeys[type]);
}

//One main live stream, the same limits as the raid follower
function PlayVotes_CanShow() {
    return Boolean(
        Play_isOn &&
        !PlayVod_isOn &&
        !PlayClip_isOn &&
        !Play_MultiEnable &&
        !PlayExtra_PicturePicture &&
        Play_data.data &&
        Play_data.data.length &&
        Play_data.data[14]
    );
}

//Called every time the main player successfully loads a live stream
function PlayVotes_SetChannel(channelId) {
    var topics = [],
        i = 0;

    if (channelId && PlayVotes_CanShow()) {
        for (i; i < PlayVotes_Types.length; i++) {
            if (PlayVotes_Setting(PlayVotes_Types[i])) topics.push(PlayVotes_TopicNames[PlayVotes_Types[i]] + channelId);
        }
    }

    //A reload of the current stream must not drop a working connection
    if (topics.length && PlayVotes_Active && PlayVotes_Topics === topics.join()) {
        //The stream just loaded, so the network is back: don't sit out the wait for the next try
        if (!PlayVotes_Socket) PlayVotes_Connect();
        return;
    }

    PlayVotes_Close();

    if (!topics.length) return;

    PlayVotes_ChannelId = channelId + '';
    PlayVotes_Topics = topics.join();
    PlayVotes_Active = true;
    PlayVotes_Retries = 0;
    PlayVotesCast_WatchOk();
    PlayVotes_WatchExpiry();
    PlayVotes_Connect();
}

function PlayVotes_Close() {
    PlayVotes_Active = false;
    PlayVotes_Generation++;
    PlayVotes_ChannelId = null;
    PlayVotes_Topics = '';
    PlayVotes_Balance = undefined;
    Main_clearTimeout(PlayVotes_RetryId);
    Main_clearTimeout(PlayVotes_WatchdogId);
    Main_clearTimeout(PlayVotes_ResultId);
    Main_clearTimeout(PlayVotes_ExpireId);
    PlayVotesCast_Reset();

    PlayVotes_DropSocket();

    for (var i = 0; i < PlayVotes_Types.length; i++) {
        Main_clearTimeout(PlayVotes_ClearIds[PlayVotes_Types[i]]);
        PlayVotes_Items[PlayVotes_Types[i]] = null;
    }

    PlayVotes_Changed();
}

function PlayVotes_DropSocket() {
    if (!PlayVotes_Socket) return;

    PlayVotes_Socket.onclose = noop_fun;
    PlayVotes_Socket.onerror = noop_fun;
    PlayVotes_Socket.onmessage = noop_fun;

    try {
        PlayVotes_Socket.close();
    } catch (e) {
        Main_Log('PlayVotes_DropSocket ' + e);
    }

    PlayVotes_Socket = null;
}

function PlayVotes_Connect() {
    if (!PlayVotes_Active) return;

    Main_clearTimeout(PlayVotes_RetryId);
    PlayVotes_DropSocket();
    PlayVotes_Socket = new WebSocket('wss://hermes.twitch.tv/v1?clientId=' + AddCode_backup_client_id);
    PlayVotes_Socket.onmessage = PlayVotes_OnMessage;
    PlayVotes_Socket.onclose = PlayVotes_OnClose;
    PlayVotes_Socket.onerror = noop_fun;
    PlayVotes_Watch();
}

function PlayVotes_Watch() {
    PlayVotes_WatchdogId = Main_setTimeout(PlayVotes_OnClose, PlayVotes_SilenceMs, PlayVotes_WatchdogId);
}

function PlayVotes_OnClose() {
    Main_clearTimeout(PlayVotes_WatchdogId);
    PlayVotes_DropSocket();

    if (!PlayVotes_Active) return;

    PlayVotes_Retries++;

    //Without updates a prediction would wait for its result forever. The next connection asks for what is on
    if (PlayVotes_Retries > 5 && PlayVotes_Items.prediction && !PlayVotes_Items.prediction.ended) PlayVotes_Clear('prediction');

    //Slower each time, but never given up while the stream is on: the network can be gone for minutes
    PlayVotes_RetryId = Main_setTimeout(PlayVotes_Connect, Math.min(PlayVotes_Retries * 3000, PlayVotes_MaxRetryMs), PlayVotes_RetryId);
}

function PlayVotes_Now() {
    return new Date().getTime() + PlayVotes_ClockOffset;
}

//The server sends nanoseconds, keep the milliseconds every WebView can read
function PlayVotes_Time(time) {
    return new Date(String(time).replace(/(\.\d{3})\d+/, '$1')).getTime() || 0;
}

function PlayVotes_SyncClock(timestamp) {
    var time = PlayVotes_Time(timestamp),
        offset = time - new Date().getTime();

    //Small differences are network delay, following them would make the countdown jump
    if (time && Math.abs(offset - PlayVotes_ClockOffset) > 1000) PlayVotes_ClockOffset = offset;
}

function PlayVotes_OnMessage(event) {
    var message, data;

    if (!PlayVotes_Active || !event.data) return;

    try {
        message = JSON.parse(event.data);
        data = message.type === 'notification' ? JSON.parse(message.notification.pubsub).data : null;
    } catch (e) {
        return;
    }

    PlayVotes_Watch();
    PlayVotes_SyncClock(message.timestamp);

    if (message.type === 'welcome') {
        PlayVotes_LoadOnSubscribe = true;
        PlayVotes_Subscribe();
    } else if (message.type === 'subscribeResponse') {
        //Ask for what is already on only once the updates are flowing, so nothing falls in between
        if (PlayVotes_LoadOnSubscribe) {
            PlayVotes_LoadOnSubscribe = false;
            PlayVotes_Load();
        }
    } else if (message.type === 'reconnect') {
        PlayVotes_OnClose();
    } else if (message.type === 'keepalive') {
        //Not before: one closed right after its welcome or subscription must not be opened again at full speed
        PlayVotes_Retries = 0;
        PlayVotes_CheckChannel();
    } else if (data && data.event && Main_A_equals_B(data.event.channel_id + '', PlayVotes_ChannelId)) {
        PlayVotes_Apply(PlayVotes_ParsePrediction(data.event));
    } else if (data && data.poll && Main_A_equals_B(data.poll.owned_by + '', PlayVotes_ChannelId)) {
        PlayVotes_Apply(PlayVotes_ParsePoll(data.poll));
    }
}

function PlayVotes_Subscribe() {
    var topics = PlayVotes_Topics.split(','),
        i = 0;

    for (i; i < topics.length; i++) {
        PlayVotes_Socket.send(
            JSON.stringify({
                type: 'subscribe',
                id: topics[i],
                subscribe: {id: topics[i], type: 'pubsub', pubsub: {topic: topics[i]}},
                timestamp: new Date().toISOString()
            })
        );
    }
}

//The main stream can change without a new stream load (picture in picture swap): follow it
function PlayVotes_CheckChannel() {
    if (PlayVotes_CanShow() && !Main_A_equals_B(Play_data.data[14] + '', PlayVotes_ChannelId)) PlayVotes_SetChannel(Play_data.data[14]);
}

//What is on now and the viewer's points. The socket only tells about changes, and never about the viewer
function PlayVotes_Load() {
    if (!PlayVotes_Active) return;

    PlayVotes_LoadStartedAt = new Date().getTime();

    FullxmlHttpGet(
        PlayClip_BaseUrl,
        Main_OAuth_User_Headers,
        PlayVotes_LoadSuccess,
        noop_fun,
        0,
        PlayVotes_Generation,
        'POST',
        JSON.stringify({
            query:
                'query { user(id: "' +
                PlayVotes_ChannelId +
                '") { id viewablePoll ' +
                PlayVotes_PollFields +
                ' channel { self { communityPoints { balance } } activePredictionEvents ' +
                PlayVotes_PredictionFields +
                ' lockedPredictionEvents ' +
                PlayVotes_PredictionFields +
                ' resolvedPredictionEvents(first: 1) { edges { node ' +
                PlayVotes_PredictionFields +
                ' } } } } }'
        })
    );
}

function PlayVotes_LoadSuccess(obj, key, id) {
    var user, channel, points, resolved;

    if (id !== PlayVotes_Generation || !PlayVotes_Active || obj.status !== 200) return;

    try {
        user = JSON.parse(obj.responseText).data.user;
        channel = user.channel;
        points = channel.self && channel.self.communityPoints;
        resolved = channel.resolvedPredictionEvents && channel.resolvedPredictionEvents.edges[0];
    } catch (e) {
        return;
    }

    PlayVotes_Balance = points ? points.balance : null;

    //Before what is on now: the one on screen may be the one that has ended
    if (resolved && PlayVotes_Setting('prediction')) PlayVotes_ApplyResolved(PlayVotes_ParsePrediction(resolved.node));
    PlayVotes_ApplyLoaded('prediction', (channel.activePredictionEvents || [])[0] || (channel.lockedPredictionEvents || [])[0]);
    PlayVotes_ApplyLoaded('poll', user.viewablePoll);
    PlayVotes_Changed();
}

function PlayVotes_ApplyLoaded(type, data) {
    var item = PlayVotes_Items[type];

    if (!PlayVotes_Setting(type)) return;

    if (data) PlayVotes_Apply(type === 'poll' ? PlayVotes_ParsePoll(data) : PlayVotes_ParsePrediction(data));
    //Gone while the connection was down. One that opened after the question was asked is just newer than the answer
    else if (item && !item.ended && item.since < PlayVotes_LoadStartedAt) {
        if (type === 'poll') PlayVotes_PollOver(item);
        else PlayVotes_Clear(type);
    }
}

//The channel's last finished prediction. Settled while the viewer was away, or on screen and its end was missed
function PlayVotes_ApplyResolved(item) {
    var old = PlayVotes_Items.prediction,
        shown = PlayVotes_Result('prediction'),
        wait;

    if (PlayVotes_Phase(item) !== 'result') return;

    if (old && old.id === item.id) {
        PlayVotes_Apply(item);
        return;
    }

    //When the picture got to the result, which can still be ahead
    item.shownAt = item.endedAt - PlayVotes_ClockOffset + PlayVotes_HoldMs();
    wait = item.shownAt - new Date().getTime();

    //How the viewer's bet ended is only known here
    if (shown && shown.id === item.id && item.mine) shown.mine = item.mine;

    if ((shown && (shown.id === item.id || shown.shownAt > item.shownAt)) || wait + PlayVotes_KeepMs() <= 0) return;

    if (wait > 0) PlayVotes_ResultId = Main_setTimeout(PlayVotes_Settle.bind(null, item), wait, PlayVotes_ResultId);
    else PlayVotes_Settle(item);
}

//The socket and GraphQL name the same fields differently
function PlayVotes_ParsePrediction(event) {
    var bet = event.self && event.self.prediction;

    return {
        type: 'prediction',
        id: event.id,
        title: event.title,
        status: event.status,
        endedAt: PlayVotes_Time(event.ended_at || event.endedAt),
        endsAt: PlayVotes_Time(event.created_at || event.createdAt) + (event.prediction_window_seconds || event.predictionWindowSeconds) * 1000,
        winner: event.winning_outcome_id || (event.winningOutcome ? event.winningOutcome.id : null),
        choices: event.outcomes.map(function (outcome) {
            return {
                id: outcome.id,
                title: outcome.title,
                amount: outcome.total_points || outcome.totalPoints || 0,
                users: outcome.total_users || outcome.totalUsers || 0
            };
        }),
        mine: bet ? {choice: bet.outcome.id, points: bet.points, won: bet.pointsWon, result: bet.result} : null
    };
}

function PlayVotes_ParsePoll(poll) {
    var left = poll.hasOwnProperty('remaining_duration_milliseconds') ? poll.remaining_duration_milliseconds : poll.remainingDurationMilliseconds,
        voter = poll.self && poll.self.voter,
        vote = voter && voter.choices && voter.choices[0];

    return {
        type: 'poll',
        id: poll.poll_id || poll.id,
        title: poll.title,
        status: poll.status,
        endsAt: PlayVotes_Now() + (left || 0),
        winner: null,
        choices: poll.choices.map(function (choice) {
            return {id: choice.choice_id || choice.id, title: choice.title, amount: choice.votes.total, users: 0};
        }),
        mine: vote ? {choice: vote.pollChoice.id, points: 0} : null
    };
}

//open = taking votes, closed = waiting for the result, result, canceled, gone = nothing left to show
function PlayVotes_Phase(item) {
    switch (item.status) {
        case 'ACTIVE':
            return item.endsAt > PlayVotes_Now() ? 'open' : 'closed';
        case 'LOCKED':
        case 'RESOLVE_PENDING':
            return 'closed';
        case 'RESOLVED':
        case 'COMPLETED':
        case 'TERMINATED':
        //Off the channel page, the result is still one
        case 'ARCHIVED':
            return 'result';
        case 'CANCELED':
        case 'CANCEL_PENDING':
            return 'canceled';
        default:
            return 'gone';
    }
}

function PlayVotes_Apply(item) {
    var old = PlayVotes_Items[item.type],
        same = Boolean(old && old.id === item.id),
        phase = PlayVotes_Phase(item);

    item.ended = phase !== 'open' && phase !== 'closed';

    if (same) {
        //An answer asked before the end can arrive after it
        if (old.ended) return;

        item.since = old.since;
        item.mine = item.mine || old.mine;
        item.seen = old.seen;

        //How the viewer's bet ended and their new points, not before the picture gets there
        if (item.type === 'prediction' && item.ended && item.mine) Main_setTimeout(PlayVotes_Load, PlayVotes_HoldMs());
    } else {
        //Deleted by a moderator after its end
        if (phase === 'gone') PlayVotes_Forget(item);

        //The end of one that was never on screen, or a late update of the one before
        if (item.ended || (old && !old.ended && phase !== 'open')) return;

        item.since = new Date().getTime();
    }

    if (phase === 'gone') PlayVotes_Clear(item.type);
    else if (phase === 'result' && item.type === 'prediction') {
        //The picture is seconds behind the streamer: hold the result until it gets there, so it spoils nothing
        old.status = 'LOCKED';
        old.ended = true;
        PlayVotes_ResultId = Main_setTimeout(PlayVotes_Settle.bind(null, item), PlayVotes_HoldMs(), PlayVotes_ResultId);
        PlayVotes_Changed();
    } else if (phase === 'result') PlayVotes_Settle(item);
    else {
        PlayVotes_Show(item);

        //Have the delay ready for the result. The answer comes to ChatLive_SetLatency
        if (item.type === 'prediction' && (!same || old.status !== item.status)) OSInterface_getLatency(0);
    }
}

function PlayVotes_Show(item) {
    PlayVotes_Items[item.type] = item;
    Main_clearTimeout(PlayVotes_ClearIds[item.type]);

    if (item.ended) {
        item.shownAt = new Date().getTime();
        PlayVotes_ClearIds[item.type] = Main_setTimeout(PlayVotes_Clear.bind(null, item.type), PlayVotes_CanceledMs, PlayVotes_ClearIds[item.type]);
    } else if (item.type === 'poll') {
        PlayVotes_ClearIds.poll = Main_setTimeout(
            PlayVotes_PollOver.bind(null, item),
            Math.max(0, item.endsAt - PlayVotes_Now()) + PlayVotes_PollEndMs,
            PlayVotes_ClearIds.poll
        );
    }

    PlayVotes_Changed();
}

//A poll ends on time even if the message saying so is lost, with the totals seen last
function PlayVotes_PollOver(item) {
    item.status = 'COMPLETED';
    PlayVotes_Settle(item);
}

//The result is in: keep it for as long as the viewer chose. The next one may be on already
function PlayVotes_Settle(item) {
    var old = PlayVotes_Items[item.type];

    item.ended = true;
    item.shownAt = item.shownAt || new Date().getTime();

    if (!PlayVotes_Results[PlayVotes_ChannelId]) PlayVotes_Results[PlayVotes_ChannelId] = {};
    PlayVotes_Results[PlayVotes_ChannelId][item.type] = item;

    if (old && old.id === item.id) {
        Main_clearTimeout(PlayVotes_ClearIds[item.type]);
        PlayVotes_Items[item.type] = null;
    }

    PlayVotes_WatchExpiry();
    PlayVotes_Changed();
}

function PlayVotes_Clear(type) {
    Main_clearTimeout(PlayVotes_ClearIds[type]);
    PlayVotes_Items[type] = null;
    PlayVotes_Changed();
}

function PlayVotes_Forget(item) {
    var shown = PlayVotes_Result(item.type);

    if (!shown || shown.id !== item.id) return;

    //Also takes it out of an open drawer
    shown.gone = true;
    PlayVotes_Results[PlayVotes_ChannelId][item.type] = null;
    PlayVotes_Changed();
}

function PlayVotes_KeepMs() {
    return PlayVotes_KeepMinutes[Settings_Obj_default('player_votes_keep')] * 60000;
}

//The last result of this channel that can still be viewed
function PlayVotes_Result(type) {
    var item = PlayVotes_Results[PlayVotes_ChannelId] && PlayVotes_Results[PlayVotes_ChannelId][type];

    return item && PlayVotes_Setting(type) && item.shownAt + PlayVotes_KeepMs() > new Date().getTime() ? item : null;
}

//What the button and the drawer are about: the one on now, or else the last result
function PlayVotes_Item(type) {
    return PlayVotes_Items[type] || PlayVotes_Result(type);
}

//Takes a result off the screen when its time is up
function PlayVotes_WatchExpiry() {
    var next = 0,
        i = 0,
        item;

    for (i; i < PlayVotes_Types.length; i++) {
        item = PlayVotes_Result(PlayVotes_Types[i]);
        if (item && (!next || item.shownAt < next)) next = item.shownAt;
    }

    Main_clearTimeout(PlayVotes_ExpireId);

    if (next) {
        PlayVotes_ExpireId = Main_setTimeout(
            function () {
                PlayVotes_Changed();
                PlayVotes_WatchExpiry();
            },
            next + PlayVotes_KeepMs() - new Date().getTime(),
            PlayVotes_ExpireId
        );
    }
}

function PlayVotes_HoldMs() {
    var latency = ChatLive_Latency[0];

    return latency > 0 && latency <= PlayVotes_MaxHoldMs ? latency : PlayVotes_DefaultHoldMs;
}

/* Countdown in the corner of the picture, with the look of the label of an ad break (AdHoldLabelSet in JAVA). */

//The time left to take part, until the viewer did or opened the drawer
function PlayVotes_OpenText(type) {
    var item = PlayVotes_Items[type];

    if (!item || item.mine || PlayVotes_Phase(item) !== 'open' || item.seen === 'open') return '';

    return (type === 'poll' ? STR_VOTES_POLL_COUNTDOWN : STR_VOTES_PREDICTION_COUNTDOWN).replace('%x', Play_timeMs(item.endsAt - PlayVotes_Now()));
}

//The time left to see how it ended, for the viewer who took part, until it was on screen in the drawer.
//It has its own line: the next one often opens right away
function PlayVotes_EndedText(type) {
    var item = PlayVotes_Items[type],
        canceled = item && item.mine && PlayVotes_Phase(item) === 'canceled',
        ended = canceled ? item : PlayVotes_Result(type),
        left;

    if (!ended || !ended.mine || ended.seen === PlayVotes_Phase(ended)) return '';

    left = ended.shownAt + (canceled ? PlayVotes_CanceledMs : PlayVotes_KeepMs()) - new Date().getTime();

    return (type === 'poll' ? STR_VOTES_POLL_RESULT_COUNTDOWN : STR_VOTES_PREDICTION_RESULT_COUNTDOWN).replace('%x', Play_timeMs(Math.max(0, left)));
}

function PlayVotes_Countdown() {
    var counting = false,
        i = 0,
        type,
        show;

    for (i; i < PlayVotes_Types.length; i++) {
        type = PlayVotes_Types[i];
        show = PlayVotes_Setting(type) === 1 && PlayVotes_IsWatched();

        if (PlayVotes_Item(type)) counting = true;

        Main_textContent('player-votes-countdown-' + type, show ? PlayVotes_OpenText(type) : '');
        Main_textContent('player-votes-countdown-' + type + '-result', show ? PlayVotes_EndedText(type) : '');
    }

    Main_clearTimeout(PlayVotes_CountdownId);

    if (!counting) return;

    PlayVotes_CountdownPlace();
    PlayVotes_CountdownId = Main_setTimeout(PlayVotes_Countdown, 1000, PlayVotes_CountdownId);
}

//Bottom left of the picture, which is smaller with the chat beside it, and above the label of an ad break.
//Bottom right while the chat covers that corner. The style sheet handles what opens over the picture
function PlayVotes_CountdownPlace() {
    var style = Main_getElementById('player-votes-countdown').style,
        chat = Play_chat_container.style,
        //What the chat beside the picture takes, in percent: the sizes of Play_SetChatSideBySide
        beside = Play_isFullScreen ? 0 : 10 + Play_FullScreenSize * 5,
        right = Play_isFullScreen && Play_isChatShown() && parseFloat(chat.left) < 20 && parseFloat(chat.top) + parseFloat(chat.height) > 80,
        bottom = beside / 2;

    //That label is sized in screen pixels, so it takes more of a 720p screen
    if (!right && Play_AdHeld[0]) bottom += Math.max(6.5, 7000 / (screen.height * window.devicePixelRatio));

    style.left = right ? 'auto' : (Play_FullScreenPosition ? 0 : beside) + '%';
    style.right = right ? 0 : 'auto';
    style.alignItems = right ? 'flex-end' : 'flex-start';
    style.bottom = bottom + '%';
}

/* Player bar and drawer. PlayerUI owns the keys, the focus and the frames; this fills in the content. */

function PlayVotes_IsDrawer(group) {
    return PlayVotes_SettingKeys.hasOwnProperty(group) || PlayVotesCast_IsStep(group);
}

function PlayVotes_Help(frame) {
    var item = PlayVotes_FrameItem(frame);

    if (frame.group === 'voteAmount') return STR_VOTES_AMOUNT_HELP;

    return item && PlayVotes_Phase(item) === 'open' ? STR_UI.playerHelpList : STR_VOTES_HELP;
}

//The first drawer is named after what it shows, its steps carry it.
//A result stays in an open drawer until the viewer closes it: past its time, and when the next one opens
function PlayVotes_FrameItem(frame) {
    var item = frame.result,
        type = frame.type || frame.group;

    //A canceled one has nothing to read, the next one may take its place
    if (item && !item.gone && PlayVotes_ChannelId && (PlayVotes_Phase(item) === 'result' || !PlayVotes_Items[type])) return item;

    return PlayVotes_Item(type);
}

function PlayVotes_IsWatched() {
    return Boolean(PlayVotes_ChannelId && PlayVotes_CanShow() && Main_A_equals_B(Play_data.data[14] + '', PlayVotes_ChannelId));
}

//The buttons to add to the player bar. An open drawer keeps its own
function PlayVotes_BarGroups() {
    if (!PlayVotes_IsWatched()) return [];

    return PlayVotes_Types.filter(function (type) {
        var drawer = PlayerUI_State.frames[1];

        return PlayVotes_Item(type) !== null || Boolean(drawer && drawer.group === type);
    });
}

//What was received changed: update what is on screen, and only rebuild it when it must
function PlayVotes_Changed() {
    var frame = PlayerUI_Frame(),
        item;

    PlayVotes_Countdown();

    if (!frame || PlayerUI_State.suspended || PlayerUI_State.mode !== 1) return;

    item = PlayVotes_FrameItem(frame);

    if (!PlayVotes_IsDrawer(frame.group)) {
        if (PlayerUI_State.barSignature !== PlayerUI_BarSignature()) PlayerUI_Render();
    } else if (!item) {
        PlayerUI_State.frames.length = 1;
        PlayerUI_Render();
        PlayerUI_ScheduleHide();
    } else if (PlayVotesCast_Expire() || frame.signature !== PlayVotes_Signature(frame, item)) {
        PlayerUI_Render();
    } else PlayVotes_Update(frame);
}

//The result of the one before, shown below the choices of the one on now. It stays with an open drawer too
function PlayVotes_LastResult(frame, item) {
    var last = PlayVotes_Result(item.type) || frame.last;

    return last && !last.gone && last.id !== item.id && PlayVotes_Phase(item) !== 'result' ? last : null;
}

function PlayVotes_Signature(frame, item) {
    var last = PlayVotes_LastResult(frame, item);

    return [
        item.id,
        last ? last.id : '',
        PlayVotes_Phase(item),
        item.mine ? item.mine.choice : '',
        PlayerUI_BarSignature(),
        PlayVotesCast_Signature(frame, item)
    ].join();
}

function PlayVotes_Render(frame, menu) {
    var item = PlayVotes_FrameItem(frame),
        i = 0,
        row;

    frame.entries = [];

    if (!item) return;

    frame.result = PlayVotes_Phase(item) === 'result' || PlayVotes_Phase(item) === 'canceled' ? item : null;
    frame.last = PlayVotes_LastResult(frame, item);
    frame.signature = PlayVotes_Signature(frame, item);
    Main_AddClass('player-ui-drawer', 'player-ui-has-info');

    //What the viewer has looked at needs no countdown
    item.seen = PlayVotes_Phase(item);
    PlayVotes_Countdown();

    if (PlayVotesCast_IsStep(frame.group)) PlayVotesCast_Render(frame, item, menu);
    else {
        for (i; i < item.choices.length; i++) {
            row = PlayVotes_AddRow(frame, menu, i);
            PlayVotes_AddSpan(row, 'player-ui-vote-share');
            PlayVotes_AddSpan(row, 'player-ui-vote-title');
            PlayVotes_AddSpan(PlayVotes_AddSpan(row, 'player-ui-vote-bar'), 'player-ui-vote-fill');
            PlayVotes_AddSpan(row, 'player-ui-vote-detail');
            frame.entries.push('vote:' + item.choices[i].id);
        }

        if (frame.last) {
            row = PlayVotes_AddRow(frame, menu, i);
            PlayVotes_AddSpan(row, 'player-ui-vote-title');
            PlayVotes_AddSpan(row, 'player-ui-vote-detail');
            frame.entries.push('last');
        }
    }

    PlayVotes_Update(frame);
    PlayVotes_TickId = Main_setInterval(PlayVotes_Tick, 1000, PlayVotes_TickId);
}

function PlayVotes_AddRow(frame, menu, index) {
    var row = Navigation_Button(menu, 'player-ui-vote-' + index, '', PlayVotesCast_Click.bind(null, index));

    row.className += ' player-ui-vote';
    row.onfocus = PlayerUI_SetIndex.bind(null, index, frame.group);

    return row;
}

function PlayVotes_AddSpan(parent, className) {
    var span = document.createElement('span');

    span.className = className;
    parent.appendChild(span);

    return span;
}

//The countdown, only while a drawer shows it
function PlayVotes_Tick() {
    var frame = PlayerUI_Frame();

    if (!frame || !PlayVotes_IsDrawer(frame.group)) Main_clearInterval(PlayVotes_TickId);
    else {
        //The result of the one before is the last row, often below the edge: seen once nothing is left to scroll down to
        if (
            frame.last &&
            frame.entries[frame.entries.length - 1] === 'last' &&
            !Main_getElementById('player-ui-drawer').classList.contains('player-ui-more-below')
        ) {
            frame.last.seen = PlayVotes_Phase(frame.last);
        }

        PlayVotes_Changed();
    }
}

function PlayVotes_Update(frame) {
    var item = PlayVotes_FrameItem(frame),
        total = PlayVotes_Total(item),
        i = 0,
        row,
        title,
        detail,
        share,
        last;

    Main_textContent('player-ui-info-status', PlayVotesCast_Message || PlayVotes_StatusText(item));
    Main_textContent('player-ui-info-points', item.type === 'prediction' ? PlayVotes_OutcomeText(item) + PlayVotes_BalanceText() : '');

    if (PlayVotesCast_IsStep(frame.group)) {
        PlayVotesCast_Update(frame, item);
        return;
    }

    Main_textContent('player-ui-info-title', item.title);

    for (i; i < item.choices.length; i++) {
        row = Main_getElementById('player-ui-vote-' + i);

        if (!row) return;

        share = total ? Math.round((item.choices[i].amount / total) * 100) + '%' : '0%';
        //With more than two choices Twitch gives them all the same color, so number them
        title = (item.choices.length > 2 ? i + 1 + '. ' : '') + item.choices[i].title;
        detail = PlayVotes_DetailText(item, item.choices[i], total);

        Main_textContentWithEle(row.querySelector('.player-ui-vote-title'), title);
        Main_textContentWithEle(row.querySelector('.player-ui-vote-share'), share);
        Main_textContentWithEle(row.querySelector('.player-ui-vote-detail'), detail);
        row.querySelector('.player-ui-vote-fill').style.width = share;
        row.setAttribute('aria-label', [title, share, detail].join(', '));
    }

    last = frame.last;
    row = last && Main_getElementById('player-ui-vote-' + i);

    if (row) {
        title = STR_VOTES_LAST_RESULT.replace('%x', function () {
            return PlayVotes_Winner(last);
        });
        detail = PlayVotes_OutcomeText(last) + last.title + (last.mine && last.mine.points ? STR_UI.separator + PlayVotes_MyBetText(last) : '');
        Main_textContentWithEle(row.querySelector('.player-ui-vote-title'), title);
        Main_textContentWithEle(row.querySelector('.player-ui-vote-detail'), detail);
        row.setAttribute('aria-label', title + ', ' + detail);
    }
}

//The choice that won, or the ones with the most votes
function PlayVotes_Winner(item) {
    var most = Math.max.apply(
        null,
        item.choices.map(function (choice) {
            return choice.amount;
        })
    );

    if (item.winner) return PlayVotes_ChoiceTitle(item, item.winner);

    return item.choices
        .filter(function (choice) {
            return choice.amount === most;
        })
        .map(function (choice) {
            return choice.title;
        })
        .join(' / ');
}

function PlayVotes_MyBetText(item) {
    return STR_VOTES_MY_BET.replace('%x', Main_formatNumber(item.mine.points)) + ' (' + PlayVotes_ChoiceTitle(item, item.mine.choice) + ')';
}

function PlayVotes_Total(item) {
    return item.choices.reduce(function (total, choice) {
        return total + choice.amount;
    }, 0);
}

function PlayVotes_ChoiceTitle(item, id) {
    for (var i = 0; i < item.choices.length; i++) {
        if (item.choices[i].id === id) return item.choices[i].title;
    }

    return '';
}

function PlayVotes_StatusText(item) {
    switch (PlayVotes_Phase(item)) {
        case 'open':
            return STR_VOTES_TIME_LEFT.replace('%x', Play_timeMs(item.endsAt - PlayVotes_Now()));
        case 'closed':
            return STR_VOTES_CLOSED;
        case 'canceled':
            return STR_VOTES_CANCELED;
        default:
            return item.winner
                ? STR_VOTES_RESULT.replace('%x', function () {
                      return PlayVotes_ChoiceTitle(item, item.winner);
                  })
                : STR_VOTES_POLL_ENDED;
    }
}

//How the viewer's own bet ended, once Twitch has paid it
function PlayVotes_OutcomeText(item) {
    var result = item.mine && item.mine.result,
        text =
            result === 'WIN'
                ? STR_VOTES_WON.replace('%x', Main_formatNumber(item.mine.won) || '0')
                : result === 'LOSE'
                  ? STR_VOTES_LOST
                  : result === 'REFUND'
                    ? STR_VOTES_REFUNDED
                    : '';

    return text ? text + STR_UI.separator : '';
}

function PlayVotes_BalanceText() {
    if (!AddUser_UserHasToken()) return STR_VOTES_SIGN_IN;
    if (PlayVotes_Balance === undefined) return STR_VOTES_BALANCE.replace('%x', '…');

    return PlayVotes_Balance === null ? STR_VOTES_NO_POINTS : STR_VOTES_BALANCE.replace('%x', Main_formatNumber(PlayVotes_Balance));
}

function PlayVotes_DetailText(item, choice, total) {
    var parts = [],
        mine = item.mine && item.mine.choice === choice.id;

    if (item.type === 'poll') {
        parts.push(STR_VOTES_VOTES.replace('%x', Main_formatCompactViewers(choice.amount)));
        if (mine) parts.push(STR_VOTES_MY_VOTE);
    } else {
        parts.push(STR_VOTES_POINTS.replace('%x', Main_formatCompactViewers(choice.amount)));
        parts.push(STR_VOTES_PEOPLE.replace('%x', Main_formatCompactViewers(choice.users)));
        if (choice.amount) parts.push(STR_VOTES_PAYS.replace('%x', PlayVotes_Ratio(total / choice.amount)));
        if (mine) parts.push(STR_VOTES_MY_BET.replace('%x', Main_formatNumber(item.mine.points)));
    }

    return parts.join(STR_UI.separator);
}

//Twitch shows what each point returns as 1:1.94
function PlayVotes_Ratio(ratio) {
    return (ratio < 100 ? ratio.toFixed(2) : Math.round(ratio) + '').replace('.', STR_UI.decimalSeparator);
}

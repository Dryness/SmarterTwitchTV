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

//Taking part in the polls and predictions PlayVotes shows: choice, amount (predictions), confirmation.
//Nothing is ever sent without the viewer confirming it, and nothing is sent again by itself.
//The same undocumented GraphQL API as the auto claims, with the same login.

//What Twitch takes from each viewer per prediction, as on its site
var PlayVotesCast_MinPoints = 10;
var PlayVotesCast_MaxPoints = 250000;
//An OK this soon after the confirmation shows is a double press, not an answer to it. Longer than the half second
//a held key takes to start repeating
var PlayVotesCast_ConfirmWaitMs = 700;

//TV WebViews repeat the key down of a held key without marking it (event.repeat stays false), so follow the key itself
var PlayVotesCast_Watching = false;
var PlayVotesCast_OkDown = false;
var PlayVotesCast_OkHeld = false;

//What is on its way: {serial, key, type, id, choice, points}
var PlayVotesCast_Sending = null;
//One for every send, so a late answer is never taken for the one to the next
var PlayVotesCast_Serial = 0;
var PlayVotesCast_SendingId = null;
//For an answer that never comes back through the bridge. Longer than the request can take: 20 seconds to connect, 20 to read
var PlayVotesCast_SendingMs = 45000;
var PlayVotesCast_Message = '';
var PlayVotesCast_MessageId = null;
var PlayVotesCast_MessageMs = 6000;
//The ids of what got no clear answer, by what was sent: trying the same one again with the same id can't count twice
var PlayVotesCast_Transactions = {};

function PlayVotesCast_Reset() {
    Main_clearTimeout(PlayVotesCast_MessageId);
    Main_clearTimeout(PlayVotesCast_SendingId);
    PlayVotesCast_Message = '';
    PlayVotesCast_Sending = null;
}

function PlayVotesCast_WatchOk() {
    if (PlayVotesCast_Watching) return;

    PlayVotesCast_Watching = true;
    //Capture, to know before the player handles the key
    window.addEventListener('keydown', PlayVotesCast_OnKey, true);
    window.addEventListener('keyup', PlayVotesCast_OnKey, true);
}

function PlayVotesCast_OnKey(event) {
    var down = event.type === 'keydown';

    if (event.keyCode !== KEY_ENTER) return;

    PlayVotesCast_OkHeld = down && PlayVotesCast_OkDown;
    PlayVotesCast_OkDown = down;
}

//The steps after the choice, each one a drawer frame
function PlayVotesCast_IsStep(group) {
    return group === 'voteAmount' || group === 'voteConfirm';
}

//Shown in place of the time left
function PlayVotesCast_Say(text, stay) {
    Main_clearTimeout(PlayVotesCast_MessageId);
    PlayVotesCast_Message = text;

    if (!stay) {
        PlayVotesCast_MessageId = Main_setTimeout(
            function () {
                PlayVotesCast_Message = '';
                PlayVotes_Changed();
            },
            PlayVotesCast_MessageMs,
            PlayVotesCast_MessageId
        );
    }

    PlayVotes_Changed();
}

function PlayVotesCast_Fill(text, values) {
    //A function, so a $ in a title the streamer wrote is left alone
    return text.replace(/\{(\w+)\}/g, function (match, name) {
        return values.hasOwnProperty(name) ? values[name] : match;
    });
}

//The most that can still go on this prediction
function PlayVotesCast_Limit(item) {
    return Math.min(PlayVotes_Balance || 0, PlayVotesCast_MaxPoints - (item.mine ? item.mine.points : 0));
}

function PlayVotesCast_Choose(item, choice) {
    //Once closed there is nothing to choose, and the drawer already says so
    if (PlayVotesCast_Sending || !choice || PlayVotes_Phase(item) !== 'open') return;

    if (!AddUser_UserHasToken()) PlayVotesCast_Say(STR_VOTES_SIGN_IN_FIRST);
    else if (item.type === 'poll') {
        if (item.mine) PlayVotesCast_Say(STR_VOTES_ALREADY_VOTED);
        else PlayVotesCast_Step('voteConfirm', item, choice.id, 0);
    } else if (item.mine && item.mine.choice !== choice.id) {
        PlayVotesCast_Say(PlayVotesCast_Fill(STR_VOTES_OTHER_CHOICE, {choice: PlayVotes_ChoiceTitle(item, item.mine.choice)}));
    } else if (PlayVotes_Balance === undefined) {
        PlayVotes_Load();
        PlayVotesCast_Say(STR_VOTES_POINTS_LOADING);
    } else if (PlayVotesCast_Limit(item) < PlayVotesCast_MinPoints) {
        PlayVotesCast_Say(STR_VOTES_NOT_ENOUGH);
    } else PlayVotesCast_Step('voteAmount', item, choice.id, 0);
}

function PlayVotesCast_Step(group, item, choice, points) {
    PlayerUI_State.frames.push({
        group: group,
        //The amount starts at the second digit, the first one is most of the points. With two digits at the tens
        index: group === 'voteAmount' && PlayVotesCast_Digits(item) > 2 ? 1 : 0,
        type: item.type,
        id: item.id,
        choice: choice,
        points: points,
        shownAt: new Date().getTime()
    });
    PlayerUI_Render();
}

//Back to the choices. The rows on screen are still those of the step, so the next update has to draw them again
function PlayVotesCast_Leave() {
    while (PlayVotesCast_IsStep(PlayerUI_Frame().group)) PlayerUI_State.frames.pop();

    PlayerUI_Frame().signature = '';
}

//A step whose poll or prediction closed or changed under it goes back to the choices. True when it did
function PlayVotesCast_Expire() {
    var frame = PlayerUI_Frame(),
        item = PlayVotes_Items[frame.type];

    if (!PlayVotesCast_IsStep(frame.group) || (item && item.id === frame.id && PlayVotes_Phase(item) === 'open')) return false;

    PlayVotesCast_Leave();
    if (PlayVotes_Item(frame.type)) PlayVotesCast_Say(STR_VOTES_TOO_LATE);

    return true;
}

//OK, or a click. Each step needs its own press: holding OK from the bar must not walk through to a bet
function PlayVotesCast_Enter(frame) {
    var item = PlayVotes_FrameItem(frame);

    if (PlayVotesCast_OkHeld || !item || !frame.entries.length) return;

    //Phone chat pauses the drawer: the step can still be about the one before
    if (PlayVotesCast_Expire()) return;

    if (frame.group === 'voteConfirm') {
        if (frame.index) PlayerUI_Back();
        else if (new Date().getTime() - frame.shownAt >= PlayVotesCast_ConfirmWaitMs) PlayVotesCast_Send(frame, item);
        //Wait again: some remotes send a held key as one press after the other
        else frame.shownAt = new Date().getTime();
    } else if (frame.group === 'voteAmount') {
        if (frame.points < PlayVotesCast_MinPoints) {
            PlayVotesCast_Say(PlayVotesCast_Fill(STR_VOTES_AMOUNT_MIN, {points: PlayVotesCast_MinPoints}));
        } else PlayVotesCast_Step('voteConfirm', item, frame.choice, frame.points);
    } else PlayVotesCast_Choose(item, item.choices[frame.index]);
}

function PlayVotesCast_Click(index) {
    var frame = PlayerUI_Frame();

    if (!frame || !PlayVotes_IsDrawer(frame.group)) return;

    //A digit is clicked to change it, and once more to go on
    if (frame.group === 'voteAmount' && frame.index !== index) {
        frame.index = index;
        PlayerUI_Focus();
        return;
    }

    frame.index = index;
    PlayVotesCast_Enter(frame);
}

function PlayVotesCast_ClickArrow(index, direction, event) {
    var frame = PlayerUI_Frame();

    event.stopPropagation();

    if (!frame || frame.group !== 'voteAmount') return;

    frame.index = index;
    PlayVotesCast_SetPoints(frame, frame.points + direction * PlayVotesCast_Place(frame, index));
    PlayerUI_Focus();
}

//The amount is set digit by digit: one column each, as many as the largest bet has
function PlayVotesCast_Digits(item) {
    return String(PlayVotesCast_Limit(item)).length;
}

//What the digit in focus is worth: 1, 10, 100...
function PlayVotesCast_Place(frame, index) {
    return Math.pow(10, frame.entries.length - 1 - index);
}

//False when the viewer can't bet that much
function PlayVotesCast_SetPoints(frame, points) {
    if (points < 0 || points > PlayVotesCast_Limit(PlayVotes_FrameItem(frame))) return false;

    frame.points = points;
    PlayVotes_Update(frame);

    return true;
}

function PlayVotesCast_MoveDigit(frame, step) {
    frame.index = Math.max(0, Math.min(frame.entries.length - 1, frame.index + step));
}

//Left and Right pick the digit, Up and Down change it and carry over, number keys write it. True when the key was one of those
function PlayVotesCast_AmountKey(frame, code) {
    var place = PlayVotesCast_Place(frame, frame.index),
        number = code >= KEY_NUMPAD_0 && code <= KEY_NUMPAD_9 ? code - KEY_NUMPAD_0 : code >= KEY_0 && code <= KEY_9 ? code - KEY_0 : -1;

    if (code === KEY_LEFT || code === KEY_RIGHT) PlayVotesCast_MoveDigit(frame, code === KEY_LEFT ? -1 : 1);
    else if (code === KEY_UP || code === KEY_DOWN) PlayVotesCast_SetPoints(frame, frame.points + (code === KEY_UP ? place : -place));
    else if (number !== -1) {
        if (PlayVotesCast_SetPoints(frame, frame.points + (number - (Math.floor(frame.points / place) % 10)) * place))
            PlayVotesCast_MoveDigit(frame, 1);
    } else return false;

    return true;
}

//What the bet would return with the totals as they are now. Later bets still move it
function PlayVotesCast_Return(item, choiceId, points) {
    var onChoice = 0,
        i = 0;

    for (i; i < item.choices.length; i++) {
        if (item.choices[i].id === choiceId) onChoice = item.choices[i].amount;
    }

    return Math.round((points * (PlayVotes_Total(item) + points)) / (onChoice + points));
}

//The answers of the confirmation: [{title, detail}]
function PlayVotesCast_Rows(item) {
    return [
        {
            title: item.type === 'poll' ? STR_VOTES_SEND_VOTE : STR_VOTES_SEND_BET,
            detail: item.type === 'poll' ? '' : STR_VOTES_NO_UNDO
        },
        {title: STR_CANCEL, detail: ''}
    ];
}

//Rebuilt only when the points at hand gain or lose a digit
function PlayVotesCast_Signature(frame, item) {
    return frame.group === 'voteAmount' ? PlayVotesCast_Digits(item) : frame.group;
}

function PlayVotesCast_Render(frame, item, menu) {
    var count = frame.group === 'voteAmount' ? PlayVotesCast_Digits(item) : PlayVotesCast_Rows(item).length,
        holder = menu,
        i = 0,
        row;

    if (frame.group === 'voteAmount') holder = PlayVotes_AddSpan(menu, 'player-ui-vote-digits');

    for (i; i < count; i++) {
        if (frame.group === 'voteAmount') {
            if (i && (count - i) % 3 === 0) PlayVotes_AddSpan(holder, 'player-ui-vote-separator').textContent = STR_NUMBER_SEPARATOR;

            row = PlayVotes_AddRow(frame, holder, i);
            row.className += ' player-ui-vote-digit';
            PlayVotes_AddSpan(row, 'player-ui-vote-up').onclick = PlayVotesCast_ClickArrow.bind(null, i, 1);
            PlayVotes_AddSpan(row, 'player-ui-vote-number');
            PlayVotes_AddSpan(row, 'player-ui-vote-down').onclick = PlayVotesCast_ClickArrow.bind(null, i, -1);
            //By its worth, so the focus stays on the same digit when one is added in front
            frame.entries.push('digit:' + (count - i));
        } else {
            row = PlayVotes_AddRow(frame, holder, i);
            PlayVotes_AddSpan(row, 'player-ui-vote-title');
            PlayVotes_AddSpan(row, 'player-ui-vote-detail');
            frame.entries.push(frame.group + ':' + i);
        }
    }

    if (frame.group === 'voteAmount') {
        PlayVotes_AddSpan(menu, 'player-ui-vote-note').id = 'player-ui-vote-pays';
        PlayVotes_AddSpan(menu, 'player-ui-vote-note').id = 'player-ui-vote-range';
    }
}

function PlayVotesCast_UpdateAmount(frame, item) {
    var limit = PlayVotesCast_Limit(item),
        i = 0,
        place,
        digit,
        row;

    //Points spent elsewhere meanwhile
    frame.points = Math.min(frame.points, limit);

    for (i; i < frame.entries.length; i++) {
        row = Main_getElementById('player-ui-vote-' + i);

        if (!row) return;

        place = PlayVotesCast_Place(frame, i);
        digit = Math.floor(frame.points / place) % 10;
        Main_textContentWithEle(row.querySelector('.player-ui-vote-number'), digit);
        //Zeros in front are only there to be changed
        row.querySelector('.player-ui-vote-number').style.opacity = frame.points >= place || place === 1 ? 1 : 0.35;
        row.querySelector('.player-ui-vote-up').style.opacity = frame.points + place <= limit ? 1 : 0.2;
        row.querySelector('.player-ui-vote-down').style.opacity = frame.points >= place ? 1 : 0.2;
        row.setAttribute('aria-label', digit + ', ' + PlayVotesCast_Fill(STR_VOTES_AMOUNT_TOTAL, {points: Main_formatNumber(frame.points) || '0'}));
    }

    Main_textContent(
        'player-ui-vote-pays',
        frame.points < PlayVotesCast_MinPoints
            ? ''
            : PlayVotesCast_Fill(STR_VOTES_AMOUNT_DETAIL, {
                  won: Main_formatNumber(PlayVotesCast_Return(item, frame.choice, frame.points)),
                  left: Main_formatNumber(PlayVotes_Balance - frame.points) || '0'
              })
    );
    Main_textContent(
        'player-ui-vote-range',
        PlayVotesCast_Fill(STR_VOTES_AMOUNT_RANGE, {min: PlayVotesCast_MinPoints, max: Main_formatNumber(limit)})
    );
}

function PlayVotesCast_Update(frame, item) {
    var rows = PlayVotesCast_Rows(item),
        choice = PlayVotes_ChoiceTitle(item, frame.choice),
        i = 0,
        row;

    if (frame.group === 'voteAmount') {
        Main_textContent('player-ui-info-title', PlayVotesCast_Fill(STR_VOTES_BET_ON, {choice: choice}));
        PlayVotesCast_UpdateAmount(frame, item);
        return;
    }

    if (item.type === 'poll') Main_textContent('player-ui-info-title', PlayVotesCast_Fill(STR_VOTES_VOTE_FOR, {choice: choice}));
    else {
        Main_textContent(
            'player-ui-info-title',
            PlayVotesCast_Fill(STR_VOTES_BET_POINTS_ON, {points: Main_formatNumber(frame.points), choice: choice})
        );
        Main_textContent(
            'player-ui-info-points',
            PlayVotesCast_Fill(STR_VOTES_BALANCE_AFTER, {
                points: Main_formatNumber(PlayVotes_Balance),
                left: Main_formatNumber(PlayVotes_Balance - frame.points) || '0'
            })
        );
    }

    for (i; i < rows.length; i++) {
        row = Main_getElementById('player-ui-vote-' + i);

        if (!row) return;

        Main_textContentWithEle(row.querySelector('.player-ui-vote-title'), rows[i].title);
        Main_textContentWithEle(row.querySelector('.player-ui-vote-detail'), rows[i].detail);
        row.setAttribute('aria-label', rows[i].title + (rows[i].detail ? ', ' + rows[i].detail : ''));
    }
}

function PlayVotesCast_NewId() {
    var id = '';

    while (id.length < 32) id += Math.floor(Math.random() * 16).toString(16);

    return id;
}

function PlayVotesCast_Send(frame, item) {
    var poll = item.type === 'poll',
        key = [item.id, frame.choice, frame.points].join(),
        input;

    if (PlayVotesCast_Sending || PlayVotes_Phase(item) !== 'open') return;

    if (!PlayVotesCast_Transactions[key]) PlayVotesCast_Transactions[key] = PlayVotesCast_NewId();

    input = poll
        ? {pollID: item.id, choiceID: frame.choice, userID: AddUser_UsernameArray[0].id + '', voteID: PlayVotesCast_Transactions[key]}
        : {eventID: item.id, outcomeID: frame.choice, points: frame.points, transactionID: PlayVotesCast_Transactions[key]};

    PlayVotesCast_Serial++;
    PlayVotesCast_Sending = {serial: PlayVotesCast_Serial, key: key, type: item.type, id: item.id, choice: frame.choice, points: frame.points};
    PlayVotesCast_SendingId = Main_setTimeout(
        PlayVotesCast_SendSuccess.bind(null, {status: 0, responseText: ''}, 0, PlayVotesCast_Serial),
        PlayVotesCast_SendingMs,
        PlayVotesCast_SendingId
    );

    FullxmlHttpGet(
        PlayClip_BaseUrl,
        Main_OAuth_User_Headers,
        PlayVotesCast_SendSuccess,
        noop_fun,
        0,
        PlayVotesCast_Serial,
        'POST',
        JSON.stringify({
            query: poll
                ? 'mutation VoteInPoll($input: VoteInPollInput!) { result: voteInPoll(input: $input) { error { code } } }'
                : 'mutation MakePrediction($input: MakePredictionInput!) { result: makePrediction(input: $input) { error { code } } }',
            variables: {input: input}
        })
    );

    PlayVotesCast_Leave();
    PlayVotesCast_Say(STR_VOTES_SENDING, true);
}

function PlayVotesCast_SendSuccess(obj, key, id) {
    var sent = PlayVotesCast_Sending,
        item = sent && PlayVotes_Items[sent.type],
        answer = null,
        result;

    //The viewer left the channel meanwhile, or this one was given up on and another may be on its way
    if (!sent || id !== sent.serial) return;

    PlayVotesCast_Sending = null;
    Main_clearTimeout(PlayVotesCast_SendingId);

    try {
        answer = JSON.parse(obj.responseText);
    } catch (e) {
        Main_Log('PlayVotesCast_SendSuccess ' + e);
    }

    result = obj.status === 200 && answer && answer.data && answer.data.result;

    if (obj.status === 401 || obj.status === 403) {
        AddCode_validateToken(0);
        PlayVotesCast_Say(STR_VOTES_SIGN_IN_FIRST);
    } else if (result && result.error && result.error.code) {
        delete PlayVotesCast_Transactions[sent.key];
        //Codes like NOT_ENOUGH_POINTS
        PlayVotesCast_Say(PlayVotesCast_Fill(STR_VOTES_REFUSED, {reason: String(result.error.code).toLowerCase().replace(/_/g, ' ')}));
    } else if (!result || result.error || answer.errors) {
        //It may have gone through, also with an API error like a timeout. The state asked for below shows whether it did
        if (answer && answer.errors) Main_Log('PlayVotesCast_SendSuccess ' + JSON.stringify(answer.errors));
        PlayVotesCast_Say(sent.type === 'poll' ? STR_VOTES_NO_ANSWER_VOTE : STR_VOTES_NO_ANSWER_BET);
    } else {
        delete PlayVotesCast_Transactions[sent.key];

        if (item && item.id === sent.id) {
            item.mine = {choice: sent.choice, points: (item.mine ? item.mine.points : 0) + sent.points};
            if (sent.points && PlayVotes_Balance) PlayVotes_Balance = Math.max(0, PlayVotes_Balance - sent.points);
            PlayVotesCast_Say(sent.type === 'poll' ? STR_VOTES_VOTE_SENT : STR_VOTES_BET_SENT);
        }
    }

    //The real points and bet, whatever the answer was
    PlayVotes_Load();
}

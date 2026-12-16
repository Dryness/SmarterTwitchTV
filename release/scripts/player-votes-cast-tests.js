/* Taking part in polls and predictions (PlayVotesCast) through the real player drawer: choice, amount with the viewer's
 * points, confirmation, what is sent and how every answer is handled. Add --built for the bundle. */
const assert = require('assert'),
    {makeWorld, emptyUser, prediction, poll} = require('./player-votes-fixture');

let checks = 0;

function check(value, label) {
    assert.ok(value, label);
    checks++;
}

function equal(value, expected, label) {
    assert.strictEqual(value, expected, label + ' (got ' + JSON.stringify(value) + ')');
    checks++;
}

const mutations = w => w.http.filter(call => /^mutation/.test(call.body.query));

//A world with the drawer of the given type open, keys through PlayerUI
function open(type, options, user) {
    const w = makeWorld(options).start(user),
        s = w.s;
    w.push(type === 'poll' ? poll() : prediction(w));
    s.PlayerUI_Show(1);
    w.group = () => s.PlayerUI_Frame().group;
    w.status = () => w.text('player-ui-info-status');
    w.amount = () =>
        s
            .PlayerUI_Frame()
            .entries.map((entry, i) => w.dom.get('player-ui-vote-' + i).querySelector('.player-ui-vote-number').textContent)
            .join('');
    w.bet = () => {
        w.press('ENTER');
        w.press('LEFT');
        w.press('RIGHT');
        w.press('RIGHT');
        w.press('UP');
        w.press('ENTER');
    };
    for (let i = 0; i < 4; i++) w.press('RIGHT');
    w.press('ENTER');
    equal(w.group(), type, 'the ' + type + ' drawer is open');
    w.answerOpen = balance => w.answer(emptyUser({self: {communityPoints: {balance}}, activePredictionEvents: []}));
    return w;
}

/* A bet from start to end */
(function () {
    const w = open('prediction'),
        s = w.s;
    equal(w.text('player-ui-info-points'), 'Your points: 1,250', 'points in view at the choice');
    w.press('DOWN');
    w.press('ENTER');
    equal(w.group(), 'voteAmount', 'OK on a choice asks for the amount');
    equal(w.text('player-ui-title'), 'How many points?', 'amount title');
    equal(w.text('player-ui-info-title'), 'Bet on "No"', 'the choice is named');
    equal(w.text('player-ui-info-points'), 'Your points: 1,250', 'points in view at the amount');
    equal(w.text('player-ui-info-status'), 'Time left: 02:00', 'time left in view at the amount');
    equal(w.amount(), '0000', 'a digit for each of the 1,250 points, at zero');
    equal(w.text('player-ui-vote-range'), 'From 10 to 1,250 points', 'with what can be bet');
    equal(w.text('player-ui-vote-pays'), '', 'and no return without an amount');
    w.press('ENTER');
    check(w.group() === 'voteAmount' && w.status() === 'The smallest bet is 10 points.', 'OK without an amount goes nowhere');
    w.press('UP');
    equal(w.amount(), '0100', 'Up changes the digit in focus');
    //(4000 + 100) * 100 / (1000 + 100)
    equal(w.text('player-ui-vote-pays'), 'Pays about 373 if it wins · Leaves 1,150', 'the amount says what it returns and leaves');
    const changed = prediction(w);
    changed.event.outcomes[1].total_points = 4100;
    w.push(changed);
    equal(w.text('player-ui-vote-pays'), 'Pays about 171 if it wins · Leaves 1,150', 'the return follows the other bets');
    equal(w.amount(), '0100', 'and the amount stays');
    w.press('ENTER');
    equal(w.group(), 'voteConfirm', 'OK on an amount asks to confirm');
    equal(w.text('player-ui-info-title'), 'Bet 100 points on "No"', 'the confirmation repeats the bet');
    equal(w.text('player-ui-info-points'), 'Your points: 1,250 (1,150 after this bet)', 'and the points it leaves');
    equal(mutations(w).length, 0, 'nothing sent before the confirmation');
    w.press('ENTER');
    equal(mutations(w).length, 0, 'a double press does not confirm');
    w.advance(800);
    w.press('ENTER');
    equal(mutations(w).length, 1, 'OK sends it');
    const input = mutations(w)[0].body.variables.input;
    equal([input.eventID, input.outcomeID, input.points].join(), 'p1,o2,100', 'the right bet is sent');
    check(/^[0-9a-f]{32}$/.test(input.transactionID), 'with its own transaction id');
    equal(w.group(), 'prediction', 'back at the choices');
    equal(w.status(), 'Sending…', 'it says it is sending');
    w.press('ENTER');
    equal(w.group(), 'prediction', 'no second bet while one is on its way');
    const asked = w.http.length;
    w.reply(200, {data: {result: {error: null}}});
    equal(w.status(), 'Your bet is placed.', 'success is confirmed');
    equal(w.text('player-ui-info-points'), 'Your points: 1,150', 'the points go down at once');
    check(w.row(1).endsWith('Your bet: 100'), 'the bet shows on its choice');
    equal(w.http.length, asked + 1, 'the real numbers are asked for');
    w.advance(6000);
    equal(w.status().indexOf('Time left'), 0, 'the message makes room for the time left');

    //More on the same choice, nothing on the other
    s.PlayerUI_Frame().index = 0;
    w.press('ENTER');
    equal(w.status(), 'You already bet on "No".', 'one choice per prediction');
    w.press('DOWN');
    w.press('ENTER');
    equal(w.group(), 'voteAmount', 'the same choice takes more points');
    w.press('RETURN');
    equal(w.group(), 'prediction', 'Back returns to the choices');
})();

/* A held OK key never gets to a bet */
(function () {
    const w = open('prediction');
    w.press('RETURN');
    equal(w.group(), 'bar', 'back on the bar button');
    w.hold('ENTER', 5000);
    equal(w.group(), 'prediction', 'holding OK on the bar button only opens the drawer');
    w.hold('ENTER', 5000);
    equal(w.group(), 'voteAmount', 'holding OK on a choice only goes to the amounts');
    w.press('UP');
    w.hold('ENTER', 5000);
    equal(w.group(), 'voteConfirm', 'holding OK on an amount only goes to the confirmation');
    equal(mutations(w).length, 0, 'and sends nothing');
    w.hold('ENTER', 5000);
    equal(mutations(w).length, 1, 'a press of its own on the confirmation sends one bet, however long');
})();

//Nor does a remote that sends a held key as one press after the other
for (const every of [50, 110, 300, 600]) {
    const w = open('poll');
    for (let held = 0; held < 10000; held += every) {
        w.press('ENTER');
        w.advance(every);
    }
    equal(w.group(), 'voteConfirm', 'presses every ' + every + ' ms stop at the confirmation');
    equal(mutations(w).length, 0, 'and send nothing');
    w.advance(800);
    w.press('ENTER');
    equal(mutations(w).length, 1, 'a press of its own after them does');
}

/* A step left open under the phone chat, with the next prediction on when it comes back */
for (const step of ['voteAmount', 'voteConfirm']) {
    const w = open('prediction'),
        s = w.s;
    s.UIFocus_Suspend = () => {};
    s.Play_ForceShowPannel = () => {};
    w.bet();
    if (step === 'voteAmount') w.press('RETURN');
    equal(w.group(), step, 'at ' + step);
    s.PlayerUI_SuspendPhone();
    w.push(prediction(w, {status: 'CANCELED'}));
    w.push(prediction(w, {id: 'p2', title: 'The next one'}));
    w.advance(5000);
    s.PlayerUI_State.suspended = false;
    w.press('ENTER');
    equal(mutations(w).length, 0, 'OK does not send the old choice to the next prediction');
    equal(w.group(), 'prediction', 'it goes back to the choices');
    equal(w.text('player-ui-info-title'), 'The next one', 'of the one on now');
    equal(w.status(), 'Too late, it has closed.', 'and says why');
}

/* Cancel and Back */
(function () {
    const w = open('prediction');
    w.bet();
    w.press('DOWN');
    w.advance(1000);
    w.press('ENTER');
    equal(w.group(), 'voteAmount', 'Cancel goes back one step');
    equal(w.amount(), '0010', 'with the amount as it was');
    w.press('RETURN');
    w.press('RETURN');
    equal(w.group(), 'bar', 'Back leaves step by step');
    equal(mutations(w).length, 0, 'nothing sent');
})();

/* What can be bet */
(function () {
    let w = open('prediction', null, emptyUser({self: {communityPoints: {balance: 9}}}));
    w.press('ENTER');
    equal(w.status(), 'You do not have enough points to bet.', 'too few points');
    w = open('prediction', null, emptyUser({self: {communityPoints: null}}));
    w.press('ENTER');
    equal(w.status(), 'You do not have enough points to bet.', 'a channel without points');
    w = open('prediction', null, emptyUser({self: {communityPoints: {balance: 9000000}}}));
    w.press('ENTER');
    equal(w.text('player-ui-vote-range'), 'From 10 to 250,000 points', 'a rich viewer can bet up to what Twitch takes');
    equal(w.amount(), '000000', 'with six digits');
    w.s.PlayVotes_Items.prediction.mine = {choice: 'o1', points: 240000};
    w.s.PlayVotes_Changed();
    equal(w.text('player-ui-vote-range'), 'From 10 to 10,000 points', 'less what is already on it');
    equal(w.amount(), '00000', 'and a digit less');
    w = open('prediction', {signedIn: false});
    w.press('ENTER');
    equal(w.status(), 'Sign in to take part.', 'signed out');
    w = open('prediction');
    w.s.PlayVotes_Balance = undefined;
    w.press('ENTER');
    equal(w.group(), 'prediction', 'no amounts while the points are not known');
})();

/* Setting the amount digit by digit */
(function () {
    const w = open('prediction', null, emptyUser({self: {communityPoints: {balance: 94}}})),
        s = w.s;
    w.press('ENTER');
    equal(w.amount(), '00', 'two digits for 94 points');
    w.press('UP');
    equal(w.amount(), '10', 'starting at the tens');
    for (let i = 0; i < 20; i++) w.press('UP');
    equal(w.amount(), '90', 'Up stops before more than the viewer has');
    w.press('RIGHT');
    for (let i = 0; i < 20; i++) w.press('UP');
    equal(w.amount(), '94', 'every point can be bet');
    equal(w.text('player-ui-vote-pays').split(' · ')[1], 'Leaves 0', 'leaving zero');
    const arrows = index =>
        ['up', 'down'].map(way => w.dom.get('player-ui-vote-' + index).querySelector('.player-ui-vote-' + way).style.opacity).join();
    equal(arrows(1), '0.2,1', 'the arrow without an effect is dimmed');
    w.press('RIGHT');
    equal(s.PlayerUI_Frame().index, 1, 'Right stops at the last digit');
    for (let i = 0; i < 5; i++) w.press('DOWN');
    equal(w.amount(), '89', 'Down carries over to the next digit');
    w.press('LEFT');
    w.press('LEFT');
    equal(s.PlayerUI_Frame().index, 0, 'Left stops at the first digit');
    for (let i = 0; i < 20; i++) w.press('DOWN');
    equal(w.amount(), '09', 'Down stops at what the digit has');
    w.press('ENTER');
    equal(w.status(), 'The smallest bet is 10 points.', 'under the minimum');

    //Number keys
    s.KEY_4 = 52;
    s.KEY_NUMPAD_2 = 98;
    s.KEY_8 = 56;
    w.press('4');
    equal(w.amount() + s.PlayerUI_Frame().index, '491', 'a number key writes the digit and moves on');
    w.press('NUMPAD_2');
    equal(w.amount(), '42', 'the number pad too');
    s.PlayerUI_Frame().index = 0;
    w.press('8');
    w.press('8');
    equal(w.amount(), '88', 'up to the last digit');
    s.PlayerUI_Frame().index = 0;
    s.KEY_9 = 57;
    s.PlayerUI_Frame().points = 85;
    s.PlayVotes_Changed();
    w.press('9');
    equal(w.amount() + s.PlayerUI_Frame().index, '850', 'a number that is too much is not taken');
    equal(w.group(), 'voteAmount', 'number keys never leave the drawer here');

    //Bonus points arrive: a third digit, the focus stays on the tens
    w.s.PlayVotes_Balance = 114;
    w.s.PlayVotes_Changed();
    equal(w.amount() + s.PlayerUI_Frame().index, '0851', 'a new digit in front keeps the amount and the focus');
    w.s.PlayVotes_Balance = 50;
    w.s.PlayVotes_Changed();
    equal(w.amount(), '50', 'points spent elsewhere lower the amount');

    //Pointer
    const click = {stopPropagation() {}};
    w.dom.get('player-ui-vote-1').querySelector('.player-ui-vote-down').onclick(click);
    equal(w.amount(), '49', 'an arrow can be clicked');
    w.dom.get('player-ui-vote-0').onclick();
    check(w.group() === 'voteAmount' && s.PlayerUI_Frame().index === 0, 'a click on a digit picks it');
    w.dom.get('player-ui-vote-0').onclick();
    equal(w.group(), 'voteConfirm', 'and once more goes on');
})();

/* It closes while the viewer is choosing */
(function () {
    let w = open('prediction');
    w.bet();
    w.advance(800);
    w.push(prediction(w, {status: 'LOCKED'}));
    equal(w.group(), 'prediction', 'a locked prediction goes back to the choices');
    equal(w.status(), 'Too late, it has closed.', 'and says why');
    w.press('ENTER');
    equal(w.group(), 'prediction', 'a closed prediction takes no bet');
    equal(mutations(w).length, 0, 'nothing sent');
    w.advance(6000);
    w.press('ENTER');
    equal(w.status(), 'Closed. Waiting for the result.', 'OK on a closed prediction adds no message to what is already shown');

    w = open('poll');
    w.push(poll({status: 'COMPLETED', remaining_duration_milliseconds: 0}));
    w.press('ENTER');
    check(w.group() === 'poll' && w.status() === 'The poll has ended.', 'nor does OK on a finished poll');

    w = open('poll');
    w.press('ENTER');
    w.push(poll({status: 'COMPLETED', remaining_duration_milliseconds: 0}));
    check(w.group() === 'poll' && w.status() === 'Too late, it has closed.', 'a poll that ends during the confirmation says so');

    w = open('prediction', {settings: {player_votes_keep: 4}});
    w.push(prediction(w, {status: 'RESOLVED', winning_outcome_id: 'o1'}));
    w.advance(20000);
    w.push(prediction(w, {id: 'p2'}));
    w.press('DOWN');
    w.press('DOWN');
    w.press('ENTER');
    equal(w.group(), 'prediction', 'OK on the last result does nothing');

    w = open('prediction');
    w.press('ENTER');
    for (let i = 0; i < 8; i++) {
        w.advance(15000);
        w.socket().message({type: 'keepalive'});
    }
    equal(w.group(), 'prediction', 'running out of time does the same');

    w = open('prediction');
    w.bet();
    w.advance(800);
    w.push(prediction(w, {id: 'p2', title: 'Another', outcomes: [{id: 'z1', title: 'Z', total_points: 0, total_users: 0}]}));
    equal(w.group(), 'prediction', 'a bet never moves over to another prediction');
    equal(w.text('player-ui-info-title'), 'Another', 'the new one is shown');

    w = open('prediction');
    w.press('ENTER');
    w.s.PlayVotes_Close();
    equal(w.group(), 'bar', 'leaving the channel closes every step');
})();

/* Answers that are not a success */
(function () {
    function bet() {
        const w = open('prediction');
        w.bet();
        w.advance(800);
        w.press('ENTER');
        w.sentId = index => mutations(w)[index].body.variables.input.transactionID;
        w.again = () => {
            w.bet();
            w.advance(800);
            w.press('ENTER');
        };
        return w;
    }

    let w = bet();
    w.reply(200, {data: {result: {error: {code: 'NOT_ENOUGH_POINTS'}}}});
    equal(w.status(), 'Twitch refused it: not enough points', 'a refusal gives the reason');
    equal(w.text('player-ui-info-points'), 'Your points: 1,250', 'and takes no points');
    equal(w.s.PlayVotes_Items.prediction.mine, null, 'and marks no bet');

    w = bet();
    const refused = w.sentId(0);
    w.reply(200, {data: {result: {error: {code: 'NOT_ENOUGH_POINTS'}}}});
    w.again();
    check(w.sentId(1) !== refused, 'a refused bet is over, the next try is a new one');

    //An API error is no proof that nothing was bet
    for (const answer of [
        {errors: [{message: 'service timeout'}], data: {result: null}},
        {errors: [{message: 'service timeout'}]},
        {errors: [{message: 'service timeout'}], data: {result: {error: null}}},
        {data: {result: {error: {}}}}
    ]) {
        w = bet();
        w.reply(200, answer);
        check(w.status().startsWith('No answer from Twitch.'), 'an API error is not called a refusal: ' + JSON.stringify(answer));
        equal(w.s.PlayVotes_Items.prediction.mine, null, 'nor a success');
        w.again();
        equal(w.sentId(1), w.sentId(0), 'and the same bet tried again keeps its id');
    }

    w = bet();
    w.reply(401, {});
    check(w.validated && w.status() === 'Sign in to take part.', 'an expired login is checked again');

    w = bet();
    const first = mutations(w)[0].body.variables.input.transactionID;
    w.reply(0, '');
    check(w.status().startsWith('No answer from Twitch.'), 'no answer is not called a failure');
    equal(mutations(w).length, 1, 'and nothing is sent again by itself');
    w.answer(
        emptyUser({
            self: {communityPoints: {balance: 1240}},
            activePredictionEvents: [
                {
                    id: 'p1',
                    title: 'Q',
                    status: 'ACTIVE',
                    createdAt: w.stamp(),
                    predictionWindowSeconds: 120,
                    outcomes: [{id: 'o1', title: 'Yes', totalUsers: 1, totalPoints: 10}],
                    self: {prediction: {points: 10, outcome: {id: 'o1'}}}
                }
            ]
        })
    );
    check(w.row(0).endsWith('Your bet: 10'), 'if it went through, the bet shows');
    w.bet();
    w.advance(800);
    w.press('ENTER');
    equal(mutations(w)[1].body.variables.input.transactionID, first, 'the same bet tried again keeps its id, so it can not count twice');
    w.reply(200, {data: {result: {error: null}}});
    w.bet();
    w.advance(800);
    w.press('ENTER');
    check(mutations(w)[2].body.variables.input.transactionID !== first, 'a new bet after an answer gets a new id');

    w = bet();
    for (let i = 0; i < 3; i++) {
        w.advance(15000);
        w.socket().message({type: 'keepalive'});
    }
    check(w.status().startsWith('No answer from Twitch.'), 'an answer that never comes does not block the drawer');

    //The answer to a bet that was given up on, with another one on its way
    for (const late of [{data: {result: {error: null}}}, {data: {result: {error: {code: 'EVENT_NOT_ACTIVE'}}}}]) {
        w = bet();
        const old = mutations(w)[0],
            answer = (call, object) => {
                const asked = w.http.indexOf(call);
                w.http[asked].success({status: 200, responseText: JSON.stringify(object)}, call.key, call.checkResult);
            };
        w.keepAlive(45000);
        check(w.status().startsWith('No answer from Twitch.'), 'the first bet is given up on');
        w.press('DOWN');
        w.again();
        equal(mutations(w)[1].body.variables.input.outcomeID, 'o2', 'another bet is sent');
        answer(old, late);
        equal(w.status(), 'Sending…', 'the late answer is not taken for the one to the second bet');
        equal(w.s.PlayVotes_Items.prediction.mine, null, 'and marks no bet');
        w.press('ENTER');
        equal(w.group(), 'prediction', 'and allows no third one meanwhile');
        w.keepAlive(45000);
        check(w.status().startsWith('No answer from Twitch.'), 'the second bet still gets its own time');
        w.again();
        equal(w.sentId(2), w.sentId(1), 'and keeps its id');
        answer(mutations(w)[2], {data: {result: {error: {code: 'EVENT_NOT_ACTIVE'}}}});
        w.press('UP');
        w.again();
        equal(mutations(w)[3].body.variables.input.outcomeID, 'o1', 'back to the first bet');
        equal(w.sentId(3), w.sentId(0), 'which has its own id still');
    }

    w = bet();
    const call = w.http[w.http.length - 1];
    w.s.PlayVotes_SetChannel('222');
    call.success({status: 200, responseText: '{"data":{"result":{"error":null}}}'}, 0, call.checkResult);
    equal(w.s.PlayVotes_Items.prediction, null, 'an answer after leaving the channel is ignored');
})();

/* A free poll vote */
(function () {
    const w = open('poll');
    w.press('DOWN');
    w.press('ENTER');
    equal(w.group(), 'voteConfirm', 'a vote needs no amount');
    equal(w.text('player-ui-info-title'), 'Vote for "Overwatch"', 'it names the choice');
    equal(w.text('player-ui-info-points'), '', 'and takes no points');
    w.advance(800);
    w.press('ENTER');
    const input = mutations(w)[0].body.variables.input;
    equal([input.pollID, input.choiceID, input.userID].join(), 'v1,c2,42', 'the right vote is sent');
    check(/^[0-9a-f]{32}$/.test(input.voteID), 'with its own id');
    equal(Object.keys(input).sort().join(), 'choiceID,pollID,userID,voteID', 'and nothing that spends points');
    w.reply(200, {data: {result: {error: null}}});
    equal(w.status(), 'Your vote is in.', 'success is confirmed');
    check(w.row(1).endsWith('Your vote'), 'the vote is marked');
    w.press('ENTER');
    equal(w.status(), 'You already voted.', 'one vote each');
    equal(mutations(w).length, 1, 'nothing more is sent');
})();

/* How the viewer's bet ended: in the drawer, with the viewer's points */
(function () {
    function ended(bet, status) {
        const w = open('prediction');
        w.s.PlayVotes_Items.prediction.mine = {choice: 'o1', points: 10};
        w.s.ChatLive_Latency[0] = 20000;
        const asked = w.http.length;
        w.push(prediction(w, {status: status || 'RESOLVED', winning_outcome_id: 'o1'}));
        w.advance(19000);
        equal(w.http.length, asked, 'the result is not asked for before the picture gets there');
        w.advance(1000);
        equal(w.http.length, asked + 1, 'then it is');
        w.answer(
            emptyUser({
                self: {communityPoints: {balance: 2570}},
                resolvedPredictionEvents: {
                    edges: [
                        {
                            node: {
                                id: 'p1',
                                title: 'Q',
                                status: 'RESOLVED',
                                createdAt: w.stamp(-60000),
                                endedAt: w.stamp(-20000),
                                predictionWindowSeconds: 60,
                                winningOutcome: {id: 'o1'},
                                outcomes: [{id: 'o1', title: 'Yes', totalUsers: 1, totalPoints: 10}],
                                self: {prediction: Object.assign({points: 10, outcome: {id: 'o1'}}, bet)}
                            }
                        }
                    ]
                }
            })
        );
        return w.status() + ' | ' + w.text('player-ui-info-points');
    }

    equal(ended({pointsWon: 1330, result: 'WIN'}), 'Result: Yes | You won 1,330 points · Your points: 2,570', 'a win');
    equal(ended({pointsWon: null, result: 'LOSE'}), 'Result: Yes | You lost your bet · Your points: 2,570', 'a loss');
    equal(ended({pointsWon: null, result: 'REFUND'}), 'Result: Yes | Your points were refunded · Your points: 2,570', 'a refund');
    equal(ended({pointsWon: null, result: null}), 'Result: Yes | Your points: 2,570', 'nothing more until it is paid');
    equal(ended({}, 'CANCELED'), 'Canceled. Points were refunded. | Your points: 2,570', 'a canceled one');

    const w = makeWorld().start(),
        asked = w.http.length;
    w.push(prediction(w));
    w.push(prediction(w, {status: 'RESOLVED', winning_outcome_id: 'o1'}));
    w.advance(40000);
    equal(w.http.length, asked, 'nothing is asked without a bet');
})();

/* The countdown in the corner goes once the bet or the vote is in, not while it is on its way */
(function () {
    const w = open('poll');
    w.s.PlayVotes_Items.poll.seen = undefined;
    w.s.PlayVotes_Changed();
    check(w.countdown('poll'), 'there before the vote');
    w.press('ENTER');
    equal(w.countdown('poll'), '', 'the steps of a vote are in the drawer too');
    w.advance(800);
    w.press('ENTER');
    w.reply(200, {data: {result: {error: null}}});
    w.s.PlayVotes_Items.poll.seen = undefined;
    w.s.PlayVotes_Changed();
    equal(w.countdown('poll'), '', 'and gone for good after it');
})();

console.log(checks + ' vote and bet checks passed');

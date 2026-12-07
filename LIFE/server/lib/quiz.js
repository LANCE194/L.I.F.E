/**
 * CPR knowledge quiz: the written side of CPR training (adult basic life support, AHA
 * guidelines, the same sequence as the CPR Guide and the Live Session checklist).
 *
 * The camera measures how compressions are done; the quiz checks that the trainee knows what to
 * do and why. Every attempt uses the whole bank (in a shuffled order chosen by the app), so the
 * first and latest attempts can be compared as a pre-test and post-test.
 *
 * Answer keys stay on the server: the app receives questions and choices only, and gets the
 * correct answers and explanations back after submitting.
 *
 * QUIZ_QUESTIONS is the default bank. Trainers and admins can edit the bank in the app (stored in
 * the quiz_questions table, seeded with these); every function below takes the bank to use.
 */

export const QUIZ_PASS_PCT = 80;

/** @type {{id:string, topic:string, text:string, choices:string[], answer:number, explanation:string}[]} */
export const QUIZ_QUESTIONS = [
    {
        id: 'Q1', topic: 'Scene safety',
        text: 'You see an adult collapse in a hallway. What should you do first?',
        choices: ['Start chest compressions immediately', 'Make sure the scene is safe for you and the person', 'Give two rescue breaths', 'Look for an AED'],
        answer: 1,
        explanation: 'Check that the scene is safe first, so you do not become a second victim. Then check responsiveness and breathing.',
    },
    {
        id: 'Q2', topic: 'Recognition',
        text: 'The person does not respond and is only gasping. What does this mean?',
        choices: ['They are breathing normally; place them on their side', 'Gasping is not normal breathing: call for help and start CPR', 'Wait one minute and check again', 'Give water and keep them warm'],
        answer: 1,
        explanation: 'Occasional gasps (agonal breathing) are a sign of cardiac arrest, not normal breathing. Treat it as no breathing and start CPR.',
    },
    {
        id: 'Q3', topic: 'Recognition',
        text: 'How long should you take to check for breathing?',
        choices: ['No more than 10 seconds', 'About 30 seconds', 'One full minute', 'Until help arrives'],
        answer: 0,
        explanation: 'Scan the chest for breathing for at least 5 but no more than 10 seconds, so compressions are not delayed.',
    },
    {
        id: 'Q4', topic: 'Calling for help',
        text: 'What is the national emergency hotline in the Philippines?',
        choices: ['117', '911', '143', '166'],
        answer: 1,
        explanation: '911 is the Philippine national emergency hotline. Call (or have someone call) and ask for an AED as soon as you find an unresponsive person who is not breathing normally.',
    },
    {
        id: 'Q5', topic: 'Hand position',
        text: 'Where do you place your hands for adult chest compressions?',
        choices: ['On the upper chest, below the collarbone', 'On the left side of the chest, over the heart', 'In the center of the chest, on the lower half of the breastbone', 'On the upper abdomen, below the ribs'],
        answer: 2,
        explanation: 'Put the heel of one hand on the center of the chest (lower half of the breastbone) and the other hand on top.',
    },
    {
        id: 'Q6', topic: 'Rate',
        text: 'What is the correct compression rate for adult CPR?',
        choices: ['60 to 80 per minute', '80 to 100 per minute', '100 to 120 per minute', '130 to 150 per minute'],
        answer: 2,
        explanation: 'Push at 100 to 120 compressions per minute. Slower compressions move too little blood; much faster ones are usually too shallow.',
    },
    {
        id: 'Q7', topic: 'Depth',
        text: 'How deep should compressions be on an adult?',
        choices: ['About 2 cm (1 inch)', 'At least 5 cm (2 inches), but not more than 6 cm (2.4 inches)', 'About 8 cm (3 inches) or more', 'As deep as possible'],
        answer: 1,
        explanation: 'Compress at least 5 cm (2 inches) and avoid going deeper than about 6 cm (2.4 inches).',
    },
    {
        id: 'Q8', topic: 'Recoil',
        text: 'Why must you let the chest come all the way back up after each compression?',
        choices: ['So you can rest between compressions', 'So the heart can refill with blood before the next compression', 'So you can count the compressions', 'It is not important'],
        answer: 1,
        explanation: 'Full chest recoil lets the heart refill. Leaning on the chest between compressions reduces the blood moved by the next one.',
    },
    {
        id: 'Q9', topic: 'Technique',
        text: 'Why should your elbows be locked and your shoulders directly over your hands?',
        choices: ['It looks more professional', 'It uses your body weight, gives deeper compressions and tires you less', 'It protects the person\'s ribs from breaking', 'So the camera can see you'],
        answer: 1,
        explanation: 'Straight arms with shoulders over the hands let you push with your body weight instead of your arm muscles, giving consistent depth with less fatigue.',
    },
    {
        id: 'Q10', topic: 'Breaths',
        text: 'For a single rescuer giving CPR to an adult, what is the compression-to-breath ratio?',
        choices: ['15 compressions to 1 breath', '15 compressions to 2 breaths', '30 compressions to 2 breaths', '50 compressions to 5 breaths'],
        answer: 2,
        explanation: 'Adult CPR is 30 compressions followed by 2 breaths, by one or two rescuers.',
    },
    {
        id: 'Q11', topic: 'Breaths',
        text: 'How long should each rescue breath take?',
        choices: ['About 1 second, just enough to make the chest rise', 'About 3 seconds, as forcefully as possible', 'About 5 seconds', 'As long as you can blow'],
        answer: 0,
        explanation: 'Give each breath over about 1 second, just enough to see the chest rise. Too much air causes stomach inflation and delays compressions.',
    },
    {
        id: 'Q12', topic: 'Hands-only CPR',
        text: 'You are untrained in rescue breaths or unwilling to give them. What should you do?',
        choices: ['Do nothing until an ambulance arrives', 'Give compressions only (hands-only CPR) at 100 to 120 per minute', 'Only check the pulse every minute', 'Shake the person to wake them up'],
        answer: 1,
        explanation: 'Hands-only CPR (continuous compressions) is far better than no CPR for an adult who suddenly collapses.',
    },
    {
        id: 'Q13', topic: 'Interruptions',
        text: 'How long may compressions be paused, for example to give breaths?',
        choices: ['Less than 10 seconds', 'Up to 30 seconds', 'Up to 1 minute', 'Pauses do not matter'],
        answer: 0,
        explanation: 'Keep pauses under 10 seconds. Blood flow drops as soon as compressions stop; the aim is compressions for at least 60% (ideally 80%) of the time.',
    },
    {
        id: 'Q14', topic: 'AED',
        text: 'An AED arrives while you are doing CPR. What do you do?',
        choices: ['Finish 10 more minutes of CPR first', 'Turn it on and follow its voice prompts as soon as possible', 'Use it only if a doctor is present', 'Wait for the ambulance crew to use it'],
        answer: 1,
        explanation: 'Use the AED as soon as it is available: turn it on and follow the prompts. Continue CPR right after a shock or a "no shock" message.',
    },
    {
        id: 'Q15', topic: 'AED',
        text: 'What must everyone do while the AED analyzes the heart rhythm or gives a shock?',
        choices: ['Keep doing compressions', 'Hold the person\'s hand', 'Stay clear: nobody touches the person', 'Give rescue breaths'],
        answer: 2,
        explanation: 'Touching the person can disturb the rhythm analysis and expose you to the shock. Say "Clear!" and make sure nobody is touching them.',
    },
    {
        id: 'Q16', topic: 'Team CPR',
        text: 'When two or more rescuers are present, how often should they switch who does compressions?',
        choices: ['Every 30 seconds', 'About every 2 minutes (or 5 cycles of 30:2)', 'Every 10 minutes', 'Never; one person does all compressions'],
        answer: 1,
        explanation: 'Compression quality drops within 1 to 2 minutes as the rescuer tires, often without them noticing. Switch about every 2 minutes, taking less than 5 seconds.',
    },
    {
        id: 'Q17', topic: 'Children',
        text: 'For a child with two rescuers present, what is the compression-to-breath ratio?',
        choices: ['30:2', '15:2', '5:1', '30:5'],
        answer: 1,
        explanation: 'With two rescuers, children and infants receive 15 compressions to 2 breaths (30:2 with a single rescuer).',
    },
    {
        id: 'Q18', topic: 'Stopping CPR',
        text: 'When may you stop CPR?',
        choices: ['After 2 minutes, whatever happens', 'When the person shows signs of life, trained help or an AED takes over, the scene becomes unsafe, or you are too exhausted to continue', 'When you feel the person is not going to survive', 'As soon as someone has called 911'],
        answer: 1,
        explanation: 'Continue until the person starts to move or breathe normally, an AED or emergency team takes over, the scene becomes unsafe, or you physically cannot go on.',
    },
];

/** The quiz as sent to the app: no answers or explanations. */
export function publicQuestions(questions = QUIZ_QUESTIONS) {
    return questions.map(({ id, topic, text, choices }) => ({ id, topic, text, choices }));
}

/**
 * Score a set of answers { Q1: choiceIndex, ... }. Every question must be answered.
 * @returns {{ correct:number, total:number, score_pct:number, passed:boolean, review: object[], topics: object[] }}
 */
export function scoreQuiz(answers, questions = QUIZ_QUESTIONS) {
    const review = questions.map(question => {
        const chosen = answers[question.id];
        return {
            id: question.id,
            topic: question.topic,
            text: question.text,
            choices: question.choices,
            chosen,
            answer: question.answer,
            correct: chosen === question.answer,
            explanation: question.explanation,
        };
    });
    const correct = review.filter(item => item.correct).length;
    const total = review.length;
    const scorePct = total ? Math.round((correct / total) * 1000) / 10 : 0;
    const byTopic = new Map();
    for (const item of review) {
        const entry = byTopic.get(item.topic) ?? { topic: item.topic, correct: 0, total: 0 };
        entry.total += 1;
        if (item.correct) entry.correct += 1;
        byTopic.set(item.topic, entry);
    }
    return { correct, total, score_pct: scorePct, passed: scorePct >= QUIZ_PASS_PCT, review, topics: [...byTopic.values()] };
}

/** Validate answers from the request: every question answered with a valid choice index. */
export function validateAnswers(body, questions = QUIZ_QUESTIONS) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'answers must be an object' };
    const clean = {};
    for (const question of questions) {
        const value = body[question.id];
        if (!Number.isInteger(value) || value < 0 || value >= question.choices.length) {
            return { error: `Answer every question (${question.id} is missing)` };
        }
        clean[question.id] = value;
    }
    return { answers: clean };
}

/** Per-question share answered correctly across attempts (item analysis for trainers). */
export function itemAnalysis(attempts, questions = QUIZ_QUESTIONS) {
    return questions.map(question => {
        const answered = attempts.filter(attempt => attempt.answers[question.id] !== undefined);
        const right = answered.filter(attempt => attempt.answers[question.id] === question.answer).length;
        const counts = question.choices.map((_, index) => answered.filter(attempt => attempt.answers[question.id] === index).length);
        return {
            id: question.id,
            topic: question.topic,
            text: question.text,
            choices: question.choices,
            answer: question.answer,
            attempts: answered.length,
            pct_correct: answered.length ? Math.round((right / answered.length) * 1000) / 10 : null,
            choice_counts: counts,
        };
    });
}

/**
 * Fixed safety text (requirements R2.1). Spoken before any character speaks: as the Conversation
 * Relay welcome greeting, or, when the call has a PIN or menu step (G6, G13), as a plain
 * <Say> before those steps (decision 0010). Written for text-to-speech: no abbreviations or symbols.
 */
export const TRAINING_NOTICE =
  'Welcome to CrisisLine. This is a training simulation with fictional characters. ' +
  'It is not an emergency service or a crisis support line, and no one on this call is a real person in danger. ' +
  // Decision 0014: callers are told their words go to an outside AI service.
  "Your words are processed by an AI service to generate the characters' replies. " +
  'If you have a real emergency, hang up now and call your local emergency number. ' +
  'You can say stop simulation at any time to end the exercise.';

/** Decision 0017 (M1): added to the notice when characters may refer to earlier calls. */
export const PAST_CALL_MEMORY_NOTICE = 'The characters may remember how your earlier practice calls went.';

/** The training notice, with the past-call sentence after the AI sentence when memory is on. */
export function trainingNotice(pastCallMemory: boolean): string {
  if (!pastCallMemory) return TRAINING_NOTICE;
  const anchor = "Your words are processed by an AI service to generate the characters' replies. ";
  return TRAINING_NOTICE.replace(anchor, `${anchor}${PAST_CALL_MEMORY_NOTICE} `);
}

/**
 * Transcript consent question (R2.5, decision 0001 Q5). No audio is recorded in any case.
 * Spoken right after the training notice, before any character speaks.
 */
export const CONSENT_QUESTION =
  'To score your call, CrisisLine can save a text transcript with personal details removed, and your trainer can review it. No audio is recorded. ' +
  'To allow this, press 1 or say I agree. To continue without saving anything, press 2 or say no.';

export const CONSENT_GRANTED_MESSAGE = 'Thank you. The transcript will be saved. The simulation starts now. Go ahead.';
export const CONSENT_DECLINED_MESSAGE =
  'Understood. Nothing you say will be saved and there will be no scorecard. The simulation starts now. Go ahead.';
export const CONSENT_REPEAT_MESSAGE =
  'Sorry, I did not get that. Press 1 or say I agree to save a transcript. Press 2 or say no to continue without saving.';
/** After a second unclear answer the call continues without saving. */
export const CONSENT_NO_ANSWER_MESSAGE =
  'I will take that as a no. Nothing will be saved and there will be no scorecard. The simulation starts now. Go ahead.';

/** Spoken when a call reaches the maximum call duration. Out of character. */
export const MAX_DURATION_MESSAGE =
  'This training call has reached its time limit, so the simulation ends now. Thank you for practicing with CrisisLine. Goodbye.';

/** Spoken, then the call hangs up, when the concurrent call limit is reached. */
export const BUSY_MESSAGE = 'Sorry, the CrisisLine training simulator is busy right now. Please try again in a few minutes. Goodbye.';

/** Welcome greeting for a new call: the training notice, then the consent question. */
export const OPENING_GREETING = `${TRAINING_NOTICE} ${CONSENT_QUESTION}`;

/** G13: optional PIN entry after the notice. Digits are read one by one on the keypad. */
export const PIN_PROMPT =
  'If you have an eight digit trainee PIN, enter it now, followed by the pound key. If not, just wait.';
export const PIN_RETRY_MESSAGE = 'That PIN was not recognized. Please try again, followed by the pound key.';
/** After the last failed attempt the call continues without linking a trainee. */
export const PIN_FAILED_MESSAGE = 'That PIN was not recognized. Continuing without a PIN.';
export const PIN_ACCEPTED_MESSAGE = 'Thank you.';

/** G6: scenario menu. Option text comes from scenario titles. */
export const MENU_INTRO = 'Choose a training scenario.';
export const MENU_RETRY_MESSAGE = 'Sorry, that is not an option.';
export const MENU_DEFAULT_MESSAGE = 'No choice was made, so the first scenario will start.';

/** Spoken when the caller uses a stop phrase (R2.2). */
export const STOP_MESSAGE =
  'Okay. Ending the simulation now. Thank you for practicing with CrisisLine. Goodbye.';

/**
 * Spoken when a caller appears to describe a real emergency (R2.3). The fiction stops and the
 * caller is pointed to real help. 988 is the United States Suicide and Crisis Lifeline.
 */
export const EMERGENCY_MESSAGE =
  'I am stopping the simulation now. This is a training line and it cannot send help. ' +
  'If you or someone else is in danger, hang up and call your local emergency number right away. ' +
  'In the United States, you can also call or text nine eight eight for the Suicide and Crisis Lifeline.';

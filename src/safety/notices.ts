/**
 * Fixed safety text (requirements R2.1). Spoken as the Conversation Relay welcome greeting,
 * before any character speaks. Written for text-to-speech: no abbreviations or symbols.
 */
export const TRAINING_NOTICE =
  'Welcome to CrisisLine. This is a training simulation with fictional characters. ' +
  'It is not an emergency service or a crisis support line, and no one on this call is a real person in danger. ' +
  'If you have a real emergency, hang up now and call your local emergency number. ' +
  'You can say stop simulation at any time to end the exercise.';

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

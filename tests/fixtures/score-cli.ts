import { canonicalJson, resultHash } from '../../src/scoring/scorer.js';
import { scoreFixture } from './scoring-fixture.js';

/** Scores the fixture in a fresh process and prints the hash and canonical result (AC8.2). */
const result = scoreFixture();
process.stdout.write(`${JSON.stringify({ hash: resultHash(result), json: canonicalJson(result) })}\n`);

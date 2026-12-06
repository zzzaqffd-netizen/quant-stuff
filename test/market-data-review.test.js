import test from 'node:test';
import assert from 'node:assert/strict';
import { validateMarketDataReview } from '../lib/market-data-review.js';

test('independent sign-off requires a distinct reviewer, submitter, explicit decision, and evidence',()=>{const r=validateMarketDataReview({observation_id:'sha256:abc',reviewer_id:'reviewer-1',submitter_id:'ingestor-1',decision:'approved',evidence_ref:'review-ticket:123'});assert.equal(r.decision,'approved');assert.throws(()=>validateMarketDataReview({observation_id:'x',reviewer_id:'same',submitter_id:'same',decision:'approved',evidence_ref:'ticket'}),/independent/);});
test('review failures reject missing evidence and unsupported decisions',()=>{assert.throws(()=>validateMarketDataReview({observation_id:'x',reviewer_id:'r',submitter_id:'s',decision:'approved'}),/evidence_ref/);assert.throws(()=>validateMarketDataReview({observation_id:'x',reviewer_id:'r',submitter_id:'s',decision:'verified',evidence_ref:'ticket'}),/decision/);});

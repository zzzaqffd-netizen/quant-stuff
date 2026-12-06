const text=(value,field)=>{if(typeof value!=='string'||!value.trim())throw new TypeError(`${field} is required`);return value.trim();};

/** Validate an independent review attestation. Authentication/authorization must be enforced by deployment middleware. */
export function validateMarketDataReview(input){
  const observation_id=text(input.observation_id,'observation_id');
  const reviewer_id=text(input.reviewer_id,'reviewer_id');
  const submitter_id=text(input.submitter_id,'submitter_id');
  if(reviewer_id===submitter_id)throw new Error('reviewer must be independent of submitter');
  if(!['approved','rejected'].includes(input.decision))throw new TypeError('decision must be approved or rejected');
  const evidence_ref=text(input.evidence_ref,'evidence_ref');
  const notes=input.notes==null?null:String(input.notes);
  return {observation_id,reviewer_id,submitter_id,decision:input.decision,evidence_ref,notes};
}

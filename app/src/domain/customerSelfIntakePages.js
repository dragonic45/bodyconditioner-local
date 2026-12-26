import {localizedSelfIntakeQuestions,selfIntakeCopy,selfIntakeRatingTargets} from './customerSelfIntakePresentation.js';

// UI navigation only. Submission fields, wording snapshots and consent versions
// remain in the existing intake/presentation contracts.
export function customerSelfIntakePages(form,language='ko') {
  const words=selfIntakeCopy(language),pages=[{id:'identity',kind:'identity',label:words.steps[0]}];
  if(!['skin','body'].includes(form.category))return pages;
  const targets=selfIntakeRatingTargets(form,language);
  for(const question of localizedSelfIntakeQuestions(form.category,language)){
    pages.push({id:`question:${question.id}`,kind:'question',label:question.label,question});
    for(const target of targets.filter(row=>row.questionId===question.id))
      pages.push({id:`rating:${target.id}`,kind:'rating',label:target.label,target});
  }
  if(form.category==='skin')pages.push({id:'products',kind:'products',label:words.products});
  else pages.push({id:'body-map',kind:'body-map',label:words.markTitle});
  pages.push({id:'notes',kind:'notes',label:words.notes},{id:'review',kind:'review',label:words.steps[2]});
  return pages;
}

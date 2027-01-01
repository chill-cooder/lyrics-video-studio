import test from 'node:test';
import assert from 'node:assert/strict';
import {createExportStatusPoller} from '../src/lib/cloudExportPolling.ts';

test('403 then successful progress clears the connection warning without losing the accepted job',async()=>{
  let reads=0,job={id:'same-job',status:'queued',completed:0};const warnings=[];
  const poller=createExportStatusPoller(async()=>{if(++reads===1)throw Error('Kaggle refused the status check (HTTP 403)');return {...job,status:'running',completed:42};},next=>{job=next;},warning=>warnings.push(warning));
  await poller.poll();assert.equal(job.status,'queued');assert.equal(job.id,'same-job');assert.match(warnings.at(-1),/does not confirm the export failed/);
  await poller.poll();assert.equal(job.status,'running');assert.equal(job.completed,42);assert.equal(warnings.at(-1),'');assert.equal(reads,2);
});

test('slow status reads cannot overlap and stopped dialogs ignore late responses',async()=>{
  let reads=0,resolve;const jobs=[],warnings=[];
  const poller=createExportStatusPoller(()=>{reads++;return new Promise(r=>{resolve=r;});},j=>jobs.push(j),w=>warnings.push(w));
  const pending=poller.poll();await poller.poll();assert.equal(reads,1);poller.stop();resolve({status:'complete'});await pending;await poller.poll();assert.deepEqual(jobs,[]);assert.deepEqual(warnings,[]);assert.equal(reads,1);
});

test('a real worker failure remains in the returned job while only the transport warning clears',async()=>{
  const workerFailure={id:'same-job',status:'failed',error:'Encoder stopped'},jobs=[],warnings=[];
  const poller=createExportStatusPoller(async()=>workerFailure,j=>jobs.push(j),w=>warnings.push(w));await poller.poll();
  assert.deepEqual(jobs,[workerFailure]);assert.deepEqual(warnings,['']);assert.equal(jobs[0].error,'Encoder stopped');
});

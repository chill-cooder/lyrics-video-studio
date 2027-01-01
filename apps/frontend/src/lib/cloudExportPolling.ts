// A failed status read is not a failed export. Keep the last verified job,
// clear only the connection warning on recovery, and ignore late UI results.
export function createExportStatusPoller<T>(read:()=>Promise<T>,onJob:(job:T)=>void,onWarning:(message:string)=>void) {
  let stopped=false,inFlight=false;
  return {
    async poll() {
      if(stopped||inFlight)return;
      inFlight=true;
      try{const job=await read();if(!stopped){onJob(job);onWarning('');}}
      catch(error){if(!stopped)onWarning(`${error instanceof Error?error.message:String(error)} Status is unavailable; this does not confirm the export failed. Checking again automatically. Do not start another job.`);}
      finally{inFlight=false;}
    },
    stop(){stopped=true;},
  };
}

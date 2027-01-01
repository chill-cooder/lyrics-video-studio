import {spawn} from 'node:child_process';
import {openSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Colab jobs are run by a small helper on the owner's Windows PC. When the studio itself runs
 * there, exporting starts the helper; the deployed site cannot, so it waits for one. */
export const canStartColabHelper=()=>process.platform==='win32'&&!process.env.VERCEL;
let started=0;
export function startColabHelper() {
  // Only one helper can run at a time (it checks), so an extra start is harmless.
  if(!canStartColabHelper()||Date.now()-started<30000)return;
  started=Date.now();
  // The job is safely queued already: a helper that cannot start must not fail it.
  try{
    const root=path.resolve(/*turbopackIgnore: true*/ process.cwd(),'../..'),log=openSync(path.join(os.tmpdir(),'lyrics-colab-helper-studio.log'),'a'),env={...process.env};
    delete env.NODE_OPTIONS;
    const child=spawn(process.execPath,['--no-warnings','--env-file=apps/frontend/.env.local','apps/renderer/colab/helper.mjs','--until-empty'],{cwd:root,env,detached:true,windowsHide:true,stdio:['ignore',log,log]});
    child.on('error',()=>{started=0;});child.unref();
  }catch{started=0;}
}

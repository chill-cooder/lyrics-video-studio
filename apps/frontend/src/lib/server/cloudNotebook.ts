import source from './cloudWorkerSource.json';
import crypto from 'node:crypto';

/** One private notebook cell: it writes the packed renderer beside itself and
 * runs it as a separate process, so nothing leaks into Kaggle's own Python. */
export function cloudNotebook(row:any,assets:Record<string,string>,options:{entry?:string;output?:string}={}) {
  const job={id:row.id,nonce:row.nonce,execution:row.progress.execution,rendererSourceSHA256:source.sourceSHA256,packSHA256:source.packSHA256,dependencies:source.dependencies,
    projectSHA256:crypto.createHash('sha256').update(JSON.stringify(row.snapshot)).digest('hex'),assets,...options};
  // JSON strings are valid Python string literals once non-ASCII text is escaped.
  const python=(value:string)=>JSON.stringify(value).replace(/[\u007f-\uffff]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
  const cell=`import json,subprocess,sys,tempfile,time
from pathlib import Path
JOB=json.loads(${python(JSON.stringify(job))})
JOB['startedAt']=int(time.time()*1000)
ROOT=Path(tempfile.mkdtemp(prefix='lyrics-export-'))
(ROOT/'job.json').write_text(json.dumps(JOB))
(ROOT/'launch.py').write_text(${python(source.launcher)})
(ROOT/'pack.txt').write_text(${python(source.pack)})
run=subprocess.Popen([sys.executable,'-u',str(ROOT/'launch.py')],stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True)
for line in run.stdout: print(line,end='',flush=True)
print('Export finished with code',run.wait())
`;
  return {nbformat:4,nbformat_minor:5,metadata:{kernelspec:{display_name:'Python 3',language:'python',name:'python3'}},cells:[{cell_type:'code',id:'web-export',metadata:{},execution_count:null,outputs:[],source:cell}]};
}

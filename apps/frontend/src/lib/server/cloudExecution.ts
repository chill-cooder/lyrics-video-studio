import {exportVideo,type ExportVideo} from '../exportVideo';

/** Frozen with the job: how and where this exact export is rendered. */
export type CloudExecution = {
  version:2; service:'kaggle'|'colab'; mode:'cpu'|'gpu'; encoder:'libx265'|'hevc_nvenc'; accelerator:null|'NvidiaTeslaT4';
  /** Browsers drawing interleaved frames for the one encoder. */
  renderers:number; video:ExportVideo; rendererSourceSHA256:string;
};
type Settings = {preset:string;fps:number;depth:number;quality:string;execution?:string};

/** Auto means Kaggle's GPUs; Colab is chosen explicitly because it needs the helper. The cloud run checks its own NVIDIA drawing and encoding and
 * stops with a clear message if either is missing; it never falls back to CPU. */
export function resolveCloudExecution(project:Settings,sourceSHA256:string):CloudExecution {
  const requested=project.execution??'auto';
  if(!['auto','colab','cpu','gpu'].includes(requested))throw Error('Choose Colab, Kaggle GPU or CPU execution.');
  const gpu=requested!=='cpu';
  return {version:2,service:requested==='colab'?'colab':'kaggle',mode:gpu?'gpu':'cpu',encoder:gpu?'hevc_nvenc':'libx265',accelerator:gpu?'NvidiaTeslaT4':null,renderers:1,video:exportVideo(project,gpu),rendererSourceSHA256:sourceSHA256};
}

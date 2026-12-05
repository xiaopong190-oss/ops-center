import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

export function savedModelSettings(){
  const directory=process.env.LOCALAPPDATA;
  if(process.platform!=='win32' || !directory || !existsSync(join(directory,'AIDataAnalysis','openai-model.dpapi')))return null;
  const script=fileURLToPath(new URL('./openai-vault.ps1',import.meta.url));
  try{
    return JSON.parse(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-File',script,'-Read'],{
      encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','ignore'],timeout:10000
    }));
  }catch{
    return null;
  }
}

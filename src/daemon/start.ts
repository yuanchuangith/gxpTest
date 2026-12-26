import {startServer} from './pipe.js';
import {checkedError} from '../config.js';
import {daemonError} from '../storage/diagnostics.js';
// Observe both exception origins without replacing Node's default fatal handling.
process.on('uncaughtExceptionMonitor',(error,origin)=>daemonError(origin,error));
startServer().catch(e=>{
  daemonError('startServer',e);
  process.send?.({error:checkedError(e)});process.disconnect?.();process.exitCode=1;
});

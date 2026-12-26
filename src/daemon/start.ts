import {startServer} from './pipe.js';
import {checkedError} from '../config.js';
startServer().catch(e=>{
  process.send?.({error:checkedError(e)});process.disconnect?.();process.exitCode=1;
});

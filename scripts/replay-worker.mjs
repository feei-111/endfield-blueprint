import {parentPort,workerData} from 'node:worker_threads';
import {replaySummary} from './verify.mjs';

const {blueprint,plan,context}=workerData;
parentPort.postMessage(await replaySummary(blueprint,plan,context));

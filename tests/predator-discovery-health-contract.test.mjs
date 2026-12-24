import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../scripts/predator-worker.mjs',import.meta.url),'utf8');
test('worker health publishes sanitized market discovery status',()=>{
 assert.match(source,/marketDiscovery=\{status:'NOT_ATTEMPTED'/);
 assert.match(source,/status:selected\?'MARKET_SELECTED':'NO_ELIGIBLE_MARKET'/);
 assert.match(source,/errorCode:code/);
 assert.match(source,/counters,marketDiscovery,gaps/);
 assert.doesNotMatch(source,/errorCode:error\.message/);
});
test('expired markets cannot bypass bounded discovery backoff',()=>{
 assert.match(source,/if\(market&&Date\.parse\(market\.close_time\)<=now\)/);
 assert.match(source,/if\(now>=nextDiscovery\)/);
 assert.doesNotMatch(source,/if\(now>=nextDiscovery\|\|market&&Date\.parse\(market\.close_time\)<=now\)/);
 assert.match(source,/discoveryBackoffMs=Math\.min\(discoveryBackoffMs\*2,120000\)/);
});
test('failed heartbeat writes use exponential retry backoff',()=>{
 assert.match(source,/heartbeatBackoffMs=Math\.min\(heartbeatBackoffMs\*2,300000\)/);
 assert.match(source,/if\(remote&&now>=nextHeartbeatAttempt\)/);
});

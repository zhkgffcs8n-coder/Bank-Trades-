import {mkdir,rm,copyFile,readdir,writeFile} from 'node:fs/promises';
import {build} from 'esbuild';
import {square} from '../netlify/functions/lib/square.mjs';

if(process.env.NETLIFY==='true'&&process.env.CONTEXT==='production'&&process.env.SQUARE_ACCESS_TOKEN){
  // Use the deployment's existing token to validate its location without making a payment.
  try{
    const {locations}=await square('/v2/locations',{signal:AbortSignal.timeout(5000)});
    const eligible=(locations??[]).filter(location=>
      location.status==='ACTIVE'&&location.country==='US'&&location.currency==='USD'&&
      location.capabilities?.includes('CREDIT_CARD_PROCESSING')&&/^[A-Z0-9]+$/.test(location.id??''));
    const configured=process.env.SQUARE_LOCATION_ID;
    if(eligible.some(location=>location.id===configured)){
      console.info('Square membership preflight: configured production location is active and card-enabled.');
    }else{
      const matches=eligible.filter(location=>configured&&location.id.startsWith(configured));
      console.warn('Square membership preflight: configured location is invalid for checkout. '+
        (matches.length===1?'Unique matching location ID: '+matches[0].id:
          'Active card-enabled USD location IDs: '+eligible.map(location=>location.id).join(', ')));
    }
  }catch{
    console.warn('Square membership preflight: could not verify the production location.');
  }
}

await rm('dist',{recursive:true,force:true});await mkdir('dist');
// Explicit public allowlist. Dashboard HTML, server code, tests and secrets never enter dist.
for(const name of ['index.html','account.css','premium.css','arcade-theme.css','arcade-crew.js','premium.js','kaibot.js','kaibot-command.js','kaibot-command.css','paper-monitor.js','paper-signal-status.js','command-layout.js','terminal-enhancements.js','btc-spot-chart.js','btc-lock-radar.js','upgrade-status.js','omega-status.js','service-worker.js','push-client.js','easy-mode.js','spot-timeframes.js','coinbase-direct.js','polymarket.css','btc-market-intel.css','btc-market-intel.js','pro-scalper-1s-chart.js'])await copyFile(name,'dist/'+name);
await build({entryPoints:['src/account-client.js'],bundle:true,minify:true,platform:'browser',target:['safari16','chrome110','firefox115'],outfile:'dist/account-client.js'});
await build({entryPoints:['src/dashboard-session.js'],bundle:true,minify:true,platform:'browser',target:['safari16','chrome110','firefox115'],outfile:'dist/dashboard-session.js'});
await build({entryPoints:['src/flip-watcher.mjs'],bundle:true,minify:true,platform:'browser',target:['safari16','chrome110','firefox115'],outfile:'dist/flip-watcher.js'});
await build({entryPoints:['src/learning-lab.js'],bundle:true,minify:true,platform:'browser',target:['safari16','chrome110','firefox115'],outfile:'dist/learning-lab.js'});
await build({entryPoints:['src/btc-predator.mjs'],bundle:true,minify:true,platform:'browser',format:'esm',target:'safari16',outfile:'dist/btc-predator.js'});
if((await readdir('dist')).some(n=>/dashboard\.html|private|\.env|package/.test(n)))throw Error('Private file in public output');

await writeFile('dist/build-version.json',JSON.stringify({version:process.env.COMMIT_REF||process.env.DEPLOY_ID||'local-build'}));

const commit = process.env.COMMIT_REF;
await writeFile('netlify/functions/lib/live-build-commit.json', JSON.stringify({commit: /^[a-f0-9]{40}$/.test(commit || '') ? commit : null}) + '\n');

await build({entryPoints:['polymarket.js'],bundle:true,platform:'browser',format:'esm',target:'safari16',outfile:'dist/polymarket.js'});

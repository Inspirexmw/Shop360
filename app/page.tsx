import fs from "node:fs";
import path from "node:path";
import FlowManager from "@/components/FlowManager";
import { getRbacPolicy } from "@/lib/role-store";
import { getAppBuild } from "@/lib/app-build";
import { getDbInfo } from "@/lib/db-info";
import { realtimeBrowserUrl, realtimeEnabled } from "@/lib/realtime";

const legacyDir = path.join(process.cwd(), "legacy");

export const dynamic = "force-dynamic";

// Runs after the legacy scripts so it can see their global state. A remote
// version is never applied while this tab still has an in-flight or queued
// write: the server's compare-and-swap rejects stale snapshots, and the
// existing recovery overlay keeps unsynced work safe.
const REALTIME_BRIDGE = `
window.__shop360Sync=(function(){
  var pending=null,applying=false,tries=0,timer=null;
  function bs(){return window.__shop360BridgeState;}
  function blocker(){return document.getElementById('shop360-state-load-blocker');}
  function canApply(){
    var s=bs();
    return s&&s.stateReady&&!s.savePending&&s.saveQueue.length===0&&!blocker()&&!applying;
  }
  function stop(){if(timer){clearTimeout(timer);timer=null;}}
  function schedule(){if(timer)return;timer=setTimeout(function(){timer=null;run();},500);}
  function run(){
    if(pending===null||blocker()){stop();return;}
    if(!canApply()){
      tries++;
      if(tries>60){stop();pending=null;}else schedule();
      return;
    }
    var v=pending;pending=null;tries=0;applying=true;
    var s=bs();var sv=s?s.saveVersion:-1;
    if(v<=sv){applying=false;if(pending!==null)schedule();return;}
    load(0,true).then(function(ok){
      if(ok&&typeof renderAll==='function')renderAll();
    }).catch(function(e){
      console.error('[shop360] live reload failed',e);
    }).then(function(){
      applying=false;
      if(pending!==null)schedule();
    });
  }
  return {
    getVersion:function(){
      var s=bs();return s?s.saveVersion:-1;
    },
    applyRemote:function(version,updatedAt){
      if(typeof version!=='number'||!isFinite(version))return false;
      var s=bs();var sv=s?s.saveVersion:-1;
      if(version<=sv)return true;
      pending=version;
      if(canApply()){stop();run();}else schedule();
      return true;
    }
  };
})();`;

export default async function Page() {
  const policy = await getRbacPolicy();
  const dbInfo = getDbInfo();
  const meta = JSON.parse(
    fs.readFileSync(path.join(legacyDir, "meta.json"), "utf-8"),
  ) as { scripts: { file: string; id: string | null }[] };

  const markup = fs.readFileSync(path.join(legacyDir, "body.html"), "utf-8");

  // The build id goes first so every later script and save request can read it.
  // The legacy scripts load from /legacy/<build>/<file>, which browsers cache per build.
  const build = getAppBuild();
  const scripts = [
    { id: "shop360-build", code: `window.SHOP360_BUILD=${JSON.stringify(build)};` },
    ...meta.scripts.map((s) => ({
      id: s.id,
      src: `/legacy/${build}/${encodeURIComponent(s.file)}`,
    })),
    { id: "shop360-realtime-bridge", code: REALTIME_BRIDGE },
  ];

  return (
    <FlowManager
      markup={markup}
      scripts={scripts}
      policy={policy}
      dbInfo={dbInfo}
      realtimeUrl={realtimeEnabled ? realtimeBrowserUrl() : null}
    />
  );
}

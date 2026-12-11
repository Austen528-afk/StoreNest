"use strict";
const exec=require("node:util").promisify(require("node:child_process").execFile);
const assert=require("node:assert/strict");
async function postgresSampler(){
  const ids=(await exec("docker",["ps","--filter","ancestor=postgres:17","--format","{{.ID}}"])).stdout.trim().split(/\s+/);
  assert.ok(ids.length===1 && /^[0-9a-f]{12}$/.test(ids[0]),"Expected the disposable PostgreSQL service");
  return async()=>{
    const raw=(await exec("docker",["exec",ids[0],"cat","/sys/fs/cgroup/memory.current","/sys/fs/cgroup/cpu.stat"],{timeout:5000})).stdout;
    const memoryBytes=Number(raw.split("\n")[0]),cpuUsec=Number(raw.match(/usage_usec (\d+)/)?.[1]);
    assert.ok(Number.isFinite(memoryBytes)&&Number.isFinite(cpuUsec));
    return {memoryBytes,cpuUsec,time:performance.now()};
  };
}
module.exports={postgresSampler};

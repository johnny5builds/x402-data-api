const owner = "0xe69c7ecf92e14307ccaa36ccc55c906ed4009d79".replace("0x", "").padStart(64, "0");
const TOPIC = "0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925";
for (const rpc of ["https://polygon.drpc.org", "https://polygon.llamarpc.com", "https://1rpc.io/matic"]) {
  const call = async (m, p) => {
    const r = await fetch(rpc, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: m, params: p }) });
    return await r.json();
  };
  try {
    const head = parseInt((await call("eth_blockNumber", [])).result, 16);
    for (const span of [10000, 200000]) {
      const a = await call("eth_getLogs", [{ fromBlock: "0x" + (head - span).toString(16), toBlock: "0x" + head.toString(16), topics: [TOPIC, "0x" + owner] }]);
      console.log(rpc, span, a.result ? a.result.length + " logs" : JSON.stringify(a.error).slice(0, 90));
      if (!a.result) break;
    }
  } catch (e) {
    console.log(rpc, "ERR", String(e.message).slice(0, 80));
  }
}

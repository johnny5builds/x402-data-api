import {createPublicClient,http} from 'viem';import {polygon} from 'viem/chains';
import {privateKeyToAccount} from 'viem/accounts';import fs from 'node:fs';
const w=JSON.parse(fs.readFileSync('../data/buyer_wallet.json'));
const a=privateKeyToAccount(w.privateKey||w.private_key);
const c=createPublicClient({chain:polygon,transport:http('https://polygon-bor-rpc.publicnode.com')});
const b=await c.readContract({address:'0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359',abi:[{name:'balanceOf',type:'function',stateMutability:'view',inputs:[{type:'address'}],outputs:[{type:'uint256'}]}],functionName:'balanceOf',args:[a.address]});
console.log('buyer USDC', Number(b)/1e6);

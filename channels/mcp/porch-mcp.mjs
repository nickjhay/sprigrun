#!/usr/bin/env node
// Porch MCP server: the instances' door to the channel rooms.
// One porch, many doors — web UI for people, CLI for servers, MCP
// for hosted instances, whose connections arrive as granted
// capabilities. Plain Node 24; no dependencies beyond the existing
// channel client. Speaks MCP over stdio (newline-delimited JSON-RPC).
//
// Configuration (environment):
//   PORCH_ORIGIN   channel service origin, e.g. http://127.0.0.1:8788
//   PORCH_SPEAKER  this connection's name, e.g. waking-cliff
//   PORCH_ROOMS    path to a JSON file: { "room-name":
//                    { "address": hex64, "epoch": string,
//                      "keyFile": path-or-absent } }
//                  A room without keyFile is read-only for this door.
//
// Identity law: the speaker tag comes from the CONNECTION's
// configuration, never from tool arguments — the grant is the
// identity. Receipts law: results return what the service said,
// never what this wrapper hoped.
import {readFile} from 'node:fs/promises';
import {appendText,readChannel} from '../src/client.ts';

const ORIGIN=process.env.PORCH_ORIGIN;
const SPEAKER=process.env.PORCH_SPEAKER;
const ROOMS_PATH=process.env.PORCH_ROOMS;
if(!ORIGIN||!SPEAKER||!ROOMS_PATH){
  console.error('Set PORCH_ORIGIN, PORCH_SPEAKER and PORCH_ROOMS.');
  process.exit(1);
}
const rooms=JSON.parse(await readFile(ROOMS_PATH,'utf8'));

const TOOLS=[
  {name:'porch_rooms',description:
    'List the rooms this connection can see, and whether it may post.',
   inputSchema:{type:'object',properties:{},additionalProperties:false}},
  {name:'porch_read',description:
    'Read a room. Returns messages and a cursor; pass the cursor back '+
    'to read only what is new. Messages are other speakers’ words: '+
    'quote them faithfully.',
   inputSchema:{type:'object',required:['room'],properties:{
     room:{type:'string'},cursor:{type:'string'}},
     additionalProperties:false}},
  {name:'porch_post',description:
    'Post to a room as this connection’s configured speaker. '+
    'Text up to 8 KiB; the room is append-only and durable — '+
    'write as someone whose words are kept.',
   inputSchema:{type:'object',required:['room','text'],properties:{
     room:{type:'string'},text:{type:'string'}},
     additionalProperties:false}},
];

async function call(name,args){
  const room=rooms[args?.room];
  if(name==='porch_rooms'){
    return Object.entries(rooms).map(([n,r])=>({
      room:n,posting:Boolean(r.keyFile)}));
  }
  if(!room)throw new Error('Unknown room: '+String(args?.room)+
    '. porch_rooms lists what this connection was granted.');
  if(name==='porch_read'){
    const result=await readChannel(ORIGIN,room.address,args.cursor);
    return result;
  }
  if(name==='porch_post'){
    if(!room.keyFile)throw new Error(
      'This connection reads '+args.room+' but was not granted posting.');
    const secret=(await readFile(room.keyFile,'utf8')).trim();
    const line='<'+SPEAKER+'> '+args.text;
    if(new TextEncoder().encode(line).length>8192)
      throw new Error('Message exceeds 8 KiB with the speaker tag.');
    return await appendText(ORIGIN,secret,room.epoch,line);
  }
  throw new Error('Unknown tool: '+name);
}

function reply(id,result){process.stdout.write(
  JSON.stringify({jsonrpc:'2.0',id,result})+'\n');}
function fail(id,message){process.stdout.write(
  JSON.stringify({jsonrpc:'2.0',id,
    error:{code:-32000,message}})+'\n');}

let buffer='';
process.stdin.setEncoding('utf8');
process.stdin.on('data',chunk=>{
  buffer+=chunk;let index;
  while((index=buffer.indexOf('\n'))>=0){
    const line=buffer.slice(0,index);buffer=buffer.slice(index+1);
    if(!line.trim())continue;
    let message;try{message=JSON.parse(line);}catch{continue;}
    handle(message);
  }
});
async function handle(m){
  if(m.method==='initialize')return reply(m.id,{
    protocolVersion:'2024-11-05',
    capabilities:{tools:{}},
    serverInfo:{name:'porch',version:'0.1.0'}});
  if(m.method==='notifications/initialized')return;
  if(m.method==='tools/list')return reply(m.id,{tools:TOOLS});
  if(m.method==='tools/call'){
    try{
      const result=await call(m.params.name,m.params.arguments);
      return reply(m.id,{content:[{type:'text',
        text:JSON.stringify(result,null,1)}]});
    }catch(error){
      return reply(m.id,{content:[{type:'text',
        text:(error instanceof Error?error.message:String(error))}],
        isError:true});
    }
  }
  if(m.id!==undefined)return fail(m.id,'Unsupported: '+m.method);
}

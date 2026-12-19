import { readFileSync, writeFileSync } from 'node:fs';
import YAML from 'yaml';
import { CONFIG_FIELDS } from '../lib/discord/config';

// Structural rules are generated from the same field metadata as the website form.
// Cross-field/URL/role relationships are enforced by both services and shared fixtures.
const properties:Record<string,unknown>={};
for(const f of CONFIG_FIELDS) {
  const schema:Record<string,unknown>={type:f.type==='boolean'?'boolean':f.type==='number'?'integer':f.type==='ids'?'array':'string',default:f.default};
  if(f.type==='number')Object.assign(schema,{minimum:f.min,maximum:f.max});
  else if(f.type==='ids')Object.assign(schema,{maxItems:100,uniqueItems:true,items:{type:'string',pattern:'^[0-9]{17,20}$'}});
  else if(f.type!=='boolean') {
    schema.maxLength=f.type==='textarea'?1800:500;
    if(f.type==='id')schema.pattern='^(?:|[0-9]{17,20})$';
    if(f.type==='color')schema.pattern='^#[0-9a-fA-F]{6}$';
    if(f.key==='retryDelays')schema.pattern='^[0-9]+(,[0-9]+){4}$';
  }
  properties[f.key]=schema;
}
properties.menus={type:'array',maxItems:25,default:[],items:{type:'object',additionalProperties:false,
 properties:{id:{type:'string',pattern:'^[a-zA-Z0-9_-]{1,64}$'},title:{type:'string',minLength:1,maxLength:100,pattern:'\\S'},description:{type:'string',maxLength:1000},channelId:{type:'string',pattern:'^[0-9]{17,20}$'},singleChoice:{type:'boolean'},entries:{type:'array',minItems:1,maxItems:20,items:{type:'object',additionalProperties:false,properties:{emoji:{type:'string',minLength:1,maxLength:100,pattern:'\\S'},label:{type:'string',minLength:1,maxLength:100,pattern:'\\S'},roleId:{type:'string',pattern:'^[0-9]{17,20}$'}},required:['emoji','label','roleId']}}},required:['id','title','description','channelId','singleChoice','entries']}};
const schema={type:'object',additionalProperties:false,properties,required:Object.keys(properties).filter(key => !['welcomeThumbnailUrl', 'welcomeBannerUrl'].includes(key)),
  'x-semantic-rules':['URLs must be HTTP(S) without credentials','Welcome images require HTTPS when set','Snowflakes fit an unsigned 64-bit integer','Five retry delays are each 1–86400 seconds','Nickname format contains {rank} and {name}','Freshness covers polling','Menu/category/emoji/role uniqueness and protected-role separation','Enabled features require guild, website and their destinations']};
const file='openapi.yaml';
let text=readFileSync(file,'utf8');
const start=text.indexOf('    DiscordSettings:\n');
if(start<0)throw new Error('DiscordSettings schema missing');
const tail=text.slice(start+'    DiscordSettings:\n'.length);
const next=tail.search(/^    [A-Za-z][A-Za-z0-9_]*:/m);
if(next<0)throw new Error('Next component schema missing');
text=text.slice(0,start)+'    DiscordSettings:\n'+YAML.stringify(schema).trimEnd().split('\n').map(line=>line ? '      '+line : '').join('\n')+'\n'+tail.slice(next);
writeFileSync(file,text);

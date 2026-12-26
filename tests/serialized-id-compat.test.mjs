import {test} from 'node:test';
import assert from 'node:assert/strict';
import {serializedId,installSerializedIdCompatibility} from '../worker/serialized-id-compat.mjs';
import {catalogGroups,recipientAddress} from '../worker/group-target.mjs';

test('compat preserva prototipo legado existente e IDs locais aceitam ambos formatos',()=>{
 const prior=globalThis.window;class OldKey{};Object.defineProperty(OldKey.prototype,'_serialized',{get(){return 'legacy';},configurable:true});
 const descriptor=Object.getOwnPropertyDescriptor(OldKey.prototype,'_serialized');
 try {globalThis.window={require:()=>OldKey,WWebJS:{getMessageModel:value=>value}};installSerializedIdCompatibility();
 assert.deepEqual(Object.getOwnPropertyDescriptor(OldKey.prototype,'_serialized'),descriptor);
 assert.equal(serializedId({_serialized:'old',$1:'new'}),'old');assert.equal(serializedId({$1:'new'}),'new');assert.equal(serializedId(undefined),null);
 } finally {if(prior===undefined)delete globalThis.window;else globalThis.window=prior;}
});

test('destinos e catalogos aceitam IDs $1 sem alterar filtros de grupo',async()=>{
 const group='120363123456789@g.us';
 assert.deepEqual(catalogGroups([{id:{$1:group},isGroup:true,name:'Grupo'}]),[{id:group,name:'Grupo'}]);
 assert.equal(await recipientAddress({getNumberId:async()=>({$1:'5511900000000@c.us'})},{},{target_type:'phone',phone:'+5511900000000'}),'5511900000000@c.us');
});

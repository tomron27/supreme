const string=(extra={})=>({type:'string',...extra});
const uuid=string({format:'uuid'});
const object=(properties,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false});
const array=(items,extra={})=>({type:'array',items,...extra});
const schemaByStatus={400:'Invalid request',401:'Invalid or missing key',403:'Permission denied',404:'List unavailable',409:'Item capacity reached',429:'Rate limit reached; honor Retry-After',503:'Service unavailable'};
const error=object({error:string(),message:string()},['error']);
const ok=(schema)=>({description:'Success',content:{'application/json':{schema}}});
const responses=schema=>({'200':ok(schema),...Object.fromEntries(Object.entries(schemaByStatus).map(([code,description])=>[code,{description,content:{'application/json':{schema:error}}}]))});
const requestBody=schema=>({required:true,content:{'application/json':{schema}}});
const get=(operationId,description,schema)=>({operationId,summary:description,responses:responses(schema)});
const post=(operationId,description,body,schema)=>({...get(operationId,description,schema),requestBody:requestBody(body)});
const itemName=string({minLength:1,maxLength:80,description:'Trim surrounding whitespace and normalize to NFC.'});
const revision={type:'integer',minimum:0};
const unit=string({enum:['each','kg']});
const quantity={type:'number',minimum:0.001,maximum:999};
const note=string({maxLength:160});
const results=object({applied:{type:'boolean'},revision});
const mutation=object({name:itemName,operationId:{...uuid,description:'Stable for retries of exactly this operation.'},generation:uuid},['name','operationId']);
const purchase=object({quantity,note,unit});
const item=object({name:itemName,active:{type:'boolean'},removed:{type:'boolean'},generation:uuid,rank:{type:'integer'},quantity,note,unit,lastBought:{type:['integer','null']},purchases:array(purchase)});
const orderAnchor={oneOf:[object({before:{type:'null'},beforeGeneration:{type:'null'}}),object({before:itemName,beforeGeneration:uuid})]};
const configuration=(kind,extra={},optional=[])=>{
  const props={kind:{const:kind},...mutation.properties,...extra};
  return object(props,Object.keys(props).filter(k=>!optional.includes(k)));
};
const editFields={quantity,unit,note,newName:itemName};
// An edit names only what changes. quantity and unit travel together, note and
// newName stand alone, and at least one field must be present.
const editConfig=(kind)=>({...configuration(kind,editFields,['quantity','unit','note','newName']),
  dependentRequired:{quantity:['unit'],unit:['quantity']},
  anyOf:[{required:['quantity']},{required:['note']},{required:['newName']}]});
const moveFields={before:{type:['string','null'],minLength:1,maxLength:80},beforeGeneration:{type:['string','null'],format:'uuid'}};
const itemOperation={oneOf:[configuration('add',{note},['generation','note']),configuration('buy'),
  editConfig('edit'),editConfig('edit_history'),
  {...configuration('move',moveFields,['before','beforeGeneration']),
    dependentRequired:{before:['beforeGeneration'],beforeGeneration:['before']},
    allOf:[{anyOf:[{not:{required:['before','beforeGeneration']}},...orderAnchor.oneOf.map(x=>({properties:x.properties,required:x.required}))]}]},
  configuration('remove'),configuration('undo'),configuration('delete_history')]};
const operationBatch=object({operations:array(itemOperation,{minItems:1,maxItems:16,description:'One operation for a single change, or up to 16 in order; use a different operationId for each element. Total body maximum 4096 bytes.'})});
const operationResults=object({results:array(object({operationId:uuid,applied:{type:'boolean'}})),revision});
const importStatus=string({enum:['to_buy','bought','both']});
const nonnegative={type:'integer',minimum:0};
const importInput=object({batchId:uuid,dryRun:{type:'boolean'},items:array(object({name:itemName,status:importStatus}),{minItems:1,maxItems:80})});
const importResult=object({batchId:uuid,dryRun:{type:'boolean'},replayed:{type:'boolean'},revision,inserted:nonnegative,wouldInsert:nonnegative,existing:nonnegative,duplicates:nonnegative,
  items:array(object({index:nonnegative,name:itemName,status:importStatus,existing:{type:'boolean'}}))});
const role=string({enum:['editor','reader']});
const snapshot=object({id:uuid,revision,items:array(item)});
const listParam=[{name:'listId',in:'path',required:true,schema:uuid}];
export const spec={
  openapi:'3.1.0',info:{title:'Supreme Agent API',version:'1.0.0',description:'Private access to a single Supreme list. The key is issued in the app and is only sent in the Authorization header. Protect it as a secret. Read list state before mutations. List and account management are not available through this API.'},
  servers:[{url:'/api/v1'}],externalDocs:{url:'/agent-api.md',description:'Setup, permissions, and examples'},
  security:[{agentKey:[]}],components:{securitySchemes:{agentKey:{type:'http',scheme:'bearer',description:'Use the access key issued for this list. Never place it in a URL.'}}},
  paths:{
    '/agent-setup':{post:{...post('redeemAgentSetup','Exchange a one-time list share link for a private access key',
      object({code:{oneOf:[uuid,string({pattern:'^sup_setup_[0-9a-f]{64}$'})],description:'The UUID from the #invite fragment of a unified share link, or the code from an older #setup link. Do not place it in a request URL.'}}),
      object({accessToken:string({writeOnly:false,description:'Private bearer credential. Store it securely; never show it in chat or logs.'}),tokenType:{const:'Bearer'},listId:uuid,role})),
      security:[],description:'Only POST consumes the link. A unified invite can be accepted once by a person or exchanged once by an agent within seven days. Legacy setup codes are usable once in five minutes. A 409 connection_limit means the link was not consumed. Store the returned key securely and use it only at this HTTPS origin.'}},
    '/lists':{get:get('listAccessibleLists','Find the one list authorized by this key',object({lists:array(object({id:uuid,name:string(),role}))}))},
    '/lists/{listId}':{parameters:listParam,get:get('readList','Read the list, items, and current generations',snapshot)},
    '/lists/{listId}/export':{parameters:listParam,get:get('exportList','Export the list name and snapshot (Editor with export permission)',object({name:string(),list:snapshot}))},
    '/lists/{listId}/items':{parameters:listParam,post:post('addOrRestoreItem','Add or restore an item (write permission)',mutation,results)},
    '/lists/{listId}/items/bought':{parameters:listParam,post:post('markItemBought','Mark an item bought (write permission)',{...mutation,required:['name','operationId','generation']},results)},
    '/lists/{listId}/operations':{parameters:listParam,post:{...post('applyListOperations','Apply one or more item actions in order',operationBatch,operationResults),description:'Add and buy require add/mark bought permission. Edit, historical edit, move, remove and undo require edit and organize. Deleting bought history requires a separate permission. A stale item returns applied:false; successful operations still commit. A request-wide error commits no item changes.'}},
    '/lists/{listId}/import':{parameters:listParam,post:{...post('importListItems','Preview or import new items by final state (write permission)',importInput,importResult),
      description:'At most 80 rows and 16 KiB per request. The import-only budget is 200 input rows per user per minute. Existing names are skipped without changes. Reuse the same batchId and items for 24-hour safe retries. A dry run never writes list items.'}},
    '/lists/{listId}/invitations':{parameters:listParam,post:post('inviteExistingAccount','Create a share invitation for an existing account (Editor with share permission)',object({email:string({format:'email',maxLength:254}),role:{...role,default:'editor'}},['email']),object({invitationCode:uuid}))}
  }
};

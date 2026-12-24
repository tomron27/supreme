const string=(extra={})=>({type:'string',...extra});
const uuid=string({format:'uuid'});
const object=(properties,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false});
const array=(items,extra={})=>({type:'array',items,...extra});
const schemaByStatus={400:'Invalid request',401:'Invalid or missing key',403:'Permission denied',404:'List unavailable',409:'Item capacity reached',429:'Rate limit reached; honor Retry-After',503:'Service unavailable'};
const error=object({error:string()});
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
const listParam=[{name:'listId',in:'path',required:true,schema:uuid}];
export const spec={
  openapi:'3.1.0',info:{title:'Supreme Agent API',version:'1.0.0',description:'Private access to a single Supreme list. The key is issued in the app and is only sent in the Authorization header. Protect it as a secret. Read list state before mutations. List and account management are not available through this API.'},
  servers:[{url:'/api/v1'}],externalDocs:{url:'/agent-api.md',description:'Setup, permissions, and examples'},
  security:[{agentKey:[]}],components:{securitySchemes:{agentKey:{type:'http',scheme:'bearer',description:'Use the access key issued for this list. Never place it in a URL.'}}},
  paths:{
    '/lists':{get:get('listAccessibleLists','Find the one list authorized by this key',object({lists:array(object({id:uuid,name:string(),role:string({enum:['owner','editor']})}))}))},
    '/lists/{listId}':{parameters:listParam,get:get('readList','Read the list, items, and current generations',object({id:uuid,revision,items:array(item)}))},
    '/lists/{listId}/items':{parameters:listParam,post:post('addOrRestoreItem','Add or restore an item (write permission)',mutation,results)},
    '/lists/{listId}/items/bought':{parameters:listParam,post:post('markItemBought','Mark an item bought (write permission)',{...mutation,required:['name','operationId','generation']},results)},
    '/lists/{listId}/invitations':{parameters:listParam,post:post('inviteExistingAccount','Create a share invitation for an existing account (owner and share permission)',object({email:string({format:'email',maxLength:254})}),object({invitationCode:uuid}))}
  }
};

const test=require("node:test");
const assert=require("node:assert/strict");
const Lead=require("../models/Lead");
const LeadList=require("../models/LeadList");
const LeadSource=require("../models/LeadSource");
const LeadTombstone=require("../models/LeadTombstone");
const WhatsAppTemplate=require("../models/WhatsAppTemplate");
const SharedDocument=require("../models/SharedDocument");
const ShineIdConfig=require("../models/ShineIdConfig");
test("Tasks CRM models keep the same Mongo collection names",()=>{
  assert.deepEqual([
    [Lead.modelName,Lead.collection.name],[LeadList.modelName,LeadList.collection.name],
    [LeadSource.modelName,LeadSource.collection.name],[LeadTombstone.modelName,LeadTombstone.collection.name],
    [WhatsAppTemplate.modelName,WhatsAppTemplate.collection.name],[SharedDocument.modelName,SharedDocument.collection.name],[ShineIdConfig.modelName,ShineIdConfig.collection.name]
  ],[
    ["Lead","leads"],["LeadList","leadlists"],["LeadSource","leadsources"],
    ["LeadTombstone","leadtombstones"],["WhatsAppTemplate","whatsapptemplates"],["SharedDocument","shareddocuments"],["ShineIdConfig","shineidconfigs"]
  ]);
});

const mongoose=require("mongoose");
// Same Tasks model name and collection: LeadSource / leadsources.
const schema=new mongoose.Schema({
  ownerId:{type:mongoose.Schema.Types.ObjectId,ref:"User",required:true,index:true},
  sharedWith:{type:[{type:mongoose.Schema.Types.ObjectId,ref:"User"}],default:[],index:true},
  kind:{type:String,enum:["sheet","manual","import"],default:"sheet"}, url:{type:String,default:"",trim:true},
  label:{type:String,default:"",trim:true,maxlength:80}, sheetId:{type:String,required:true}, gid:{type:String,default:"0"},
  enabled:{type:Boolean,default:true}, lastHash:{type:String,default:""}, lastSyncedAt:Date,lastCheckedAt:Date,
  lastError:{type:String,default:""}
},{timestamps:true,collection:"leadsources"});
schema.index({ownerId:1,sheetId:1,gid:1},{unique:true});
module.exports=mongoose.models.LeadSource||mongoose.model("LeadSource",schema,"leadsources");

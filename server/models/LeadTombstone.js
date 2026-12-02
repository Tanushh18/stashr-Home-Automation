const mongoose=require("mongoose");
// Same Tasks model name and collection: LeadTombstone / leadtombstones.
const schema=new mongoose.Schema({
  ownerId:{type:mongoose.Schema.Types.ObjectId,ref:"User",required:true}, phone:{type:String,required:true},
  deletedAt:{type:Date,default:()=>new Date(),expires:60*60*24*365}
},{collection:"leadtombstones"});
schema.index({ownerId:1,phone:1},{unique:true});
module.exports=mongoose.models.LeadTombstone||mongoose.model("LeadTombstone",schema,"leadtombstones");

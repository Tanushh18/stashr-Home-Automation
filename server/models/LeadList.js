const mongoose=require("mongoose");
// Same Tasks model name and collection: LeadList / leadlists.
const schema=new mongoose.Schema({
  name:{type:String,required:true,trim:true,maxlength:80}, key:{type:String,required:true,unique:true},
  seededAt:{type:Date,default:null}, createdBy:{type:mongoose.Schema.Types.ObjectId,ref:"User"}
},{timestamps:true,collection:"leadlists"});
module.exports=mongoose.models.LeadList||mongoose.model("LeadList",schema,"leadlists");

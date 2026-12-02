const mongoose=require("mongoose");
// Same Tasks model name and collection: SharedDocument / shareddocuments.
const schema=new mongoose.Schema({
  title:{type:String,required:true,trim:true,maxlength:120}, kind:{type:String,enum:["file","link"],required:true},
  url:{type:String,required:true}, publicId:{type:String,default:null}, resourceType:{type:String,default:null},
  fileName:{type:String,default:""}, createdBy:{type:mongoose.Schema.Types.ObjectId,ref:"User",required:true},
  createdByName:{type:String,default:""}
},{timestamps:true,collection:"shareddocuments"});
module.exports=mongoose.models.SharedDocument||mongoose.model("SharedDocument",schema,"shareddocuments");

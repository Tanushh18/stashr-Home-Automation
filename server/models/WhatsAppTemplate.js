const mongoose=require("mongoose");
// Same Tasks model name and collection: WhatsAppTemplate / whatsapptemplates.
const schema=new mongoose.Schema({
  name:{type:String,required:true,trim:true,maxlength:80}, text:{type:String,default:"",trim:true,maxlength:2000},
  imageUrl:{type:String,default:""}, imagePublicId:{type:String,default:null}, imageResourceType:{type:String,default:null},
  sheets:{type:[String],default:[]}, createdBy:{type:mongoose.Schema.Types.ObjectId,ref:"User"}
},{timestamps:true,collection:"whatsapptemplates"});
module.exports=mongoose.models.WhatsAppTemplate||mongoose.model("WhatsAppTemplate",schema,"whatsapptemplates");

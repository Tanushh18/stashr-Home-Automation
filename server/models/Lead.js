const mongoose = require("mongoose");
// Same Tasks model name and collection: Lead / leads.
const schema = new mongoose.Schema({
  ownerId:{type:mongoose.Schema.Types.ObjectId,ref:"User",required:true,index:true}, phone:{type:String,required:true},
  name:{type:String,default:""}, plotInFarukhNagar:{type:String,default:""}, plotManual:{type:Boolean,default:false},
  category:{type:String,default:""}, status:{type:String,default:""}, requirement:{type:String,default:""},
  address:{type:String,default:""}, budget:{type:String,default:""}, notes:{type:String,default:""},
  sourceIds:{type:[mongoose.Schema.Types.ObjectId],default:[]}, origin:{type:String,default:""}, banner:{type:String,default:""},
  originId:{type:mongoose.Schema.Types.ObjectId,default:null}, sheetDate:Date, archived:{type:Boolean,default:false},
  alternatePhones:{type:[String],default:[]}, email:{type:String,default:""}, info:{type:String,default:""},
  updatedById:{type:mongoose.Schema.Types.ObjectId,ref:"User",default:null}, updatedByName:{type:String,default:""},
  statusUpdatedAt:{type:Date,default:null}, editedAt:{type:Date,default:null}, notInterestedAt:{type:Date,default:null,index:true},
  whatsappSentAt:{type:Date,default:null}, whatsappTemplateId:{type:mongoose.Schema.Types.ObjectId,ref:"WhatsAppTemplate",default:null},
  whatsappHistory:{type:[{_id:false,at:{type:Date,required:true},templateName:{type:String,default:""},byName:{type:String,default:""}}],default:[]},
  smsState:{type:String,default:""}, smsAttempts:{type:Number,default:0}, smsClaimedAt:{type:Date,default:null},
  smsSentAt:{type:Date,default:null}, smsError:{type:String,default:""},
  followUpAt:{type:Date,default:null,index:true}, followUpNote:{type:String,default:""}, followUpReminderId:{type:mongoose.Schema.Types.ObjectId,default:null},
  smsHistory:{type:[{_id:false,at:{type:Date,required:true},sheet:{type:String,default:""},status:{type:String,default:""},deviceName:{type:String,default:""}}],default:[]}
},{timestamps:true,collection:"leads"});
schema.index({ownerId:1,phone:1},{unique:true}); schema.index({ownerId:1,archived:1,sheetDate:-1});
schema.index({archived:1,createdAt:-1}); schema.index({sourceIds:1}); schema.index({banner:1,archived:1,createdAt:-1}); schema.index({ownerId:1,archived:1,createdAt:-1,_id:-1});
schema.index({sourceIds:1,archived:1,createdAt:-1,_id:-1}); schema.index({origin:1,archived:1,whatsappSentAt:1,createdAt:-1,_id:-1});
schema.index({origin:1,archived:1,smsState:1,createdAt:1,_id:1});
module.exports=mongoose.models.Lead||mongoose.model("Lead",schema,"leads");

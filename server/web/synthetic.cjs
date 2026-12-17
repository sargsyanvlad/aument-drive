function syntheticDrive(){
 const start=Date.now()-1200000;
 return Array.from({length:81},(_,i)=>{
 const speed=Math.round(60*Math.abs(Math.sin(i*Math.PI/20)));
 return {at:start+15000*i,speed,rpm:700+speed*25,oil:Math.min(95,25+i*2),coolant:Math.min(90,25+i*3),fuel:40-i/80,range:320-Math.round(i/8),odo:1000+Math.floor(i/8),pFL:2.4,pFR:2.4,pRL:2.6,pRR:2.6,tFL:20,tFR:20,tRL:21,tRR:21}
 })
}
module.exports=syntheticDrive;

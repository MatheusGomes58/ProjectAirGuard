// Desenho do gauge de AQI e do histórico, iguais ao protótipo (web/app.js).
export function drawGauge(canvas,score,activeColor){
  if(!canvas)return;
  var ctx=canvas.getContext('2d');var dpr=window.devicePixelRatio||1;
  var cssW=220,cssH=130;canvas.style.width=cssW+'px';canvas.style.height=cssH+'px';
  canvas.width=Math.floor(cssW*dpr);canvas.height=Math.floor(cssH*dpr);
  ctx.setTransform(1,0,0,1,0,0);ctx.scale(dpr,dpr);
  var W=cssW,H=cssH,cx=W/2,cy=H-18,radius=80,sA=Math.PI;
  ctx.clearRect(0,0,W,H);

  // Background arc
  ctx.beginPath();ctx.arc(cx,cy,radius,sA,2*Math.PI);ctx.lineWidth=14;
  ctx.strokeStyle='rgba(255,255,255,0.05)';ctx.lineCap='round';ctx.stroke();

  // Colored segments (AQI 5→1: ruim à excelente)
  var segs=[
    {s:0,e:.2,c:'#FF5252'},{s:.2,e:.4,c:'#FFA726'},
    {s:.4,e:.6,c:'#FFEE58'},{s:.6,e:.8,c:'#66BB6A'},{s:.8,e:1,c:'#00C853'}
  ];
  for(var i=0;i<segs.length;i++){
    ctx.beginPath();ctx.arc(cx,cy,radius,sA+segs[i].s*Math.PI,sA+segs[i].e*Math.PI);
    ctx.lineWidth=14;ctx.strokeStyle=segs[i].c+'22';ctx.lineCap='butt';ctx.stroke();
  }

  // Active arc
  if(score>0){
    var g=ctx.createLinearGradient(cx-radius,cy,cx+radius,cy);
    g.addColorStop(0,'#FF5252');g.addColorStop(.25,'#FFA726');
    g.addColorStop(.5,'#FFEE58');g.addColorStop(.75,'#66BB6A');g.addColorStop(1,'#00C853');
    ctx.beginPath();ctx.arc(cx,cy,radius,sA,sA+(score/100)*Math.PI);
    ctx.lineWidth=14;ctx.strokeStyle=g;ctx.lineCap='round';ctx.stroke();
  }

  // Tick marks
  for(var i=0;i<=20;i++){
    var a=sA+(i/20)*Math.PI,m=(i%4===0),tl=m?10:5;
    var x1=cx+Math.cos(a)*(radius-10),y1=cy+Math.sin(a)*(radius-10);
    var x2=cx+Math.cos(a)*(radius-10-tl),y2=cy+Math.sin(a)*(radius-10-tl);
    ctx.beginPath();ctx.moveTo(x1,y1);ctx.lineTo(x2,y2);
    ctx.lineWidth=m?2:1;ctx.strokeStyle=m?'rgba(255,255,255,0.55)':'rgba(255,255,255,0.18)';ctx.stroke();
  }

  // Labels AQI
  ctx.fillStyle='rgba(255,255,255,0.55)';ctx.font='bold 10px sans-serif';
  ctx.textAlign='center';ctx.textBaseline='middle';
  var lbs=['5','4','3','2','1'];
  for(var i=0;i<5;i++){
    var a=sA+(i/4)*Math.PI;
    ctx.fillText(lbs[i],cx+Math.cos(a)*(radius-28),cy+Math.sin(a)*(radius-28));
  }

  // Needle
  var na=sA+(score/100)*Math.PI,nl=radius-5;
  var nx=cx+Math.cos(na)*nl,ny=cy+Math.sin(na)*nl;
  var pa=na+Math.PI/2,bw=4;
  var bx1=cx+Math.cos(pa)*bw,by1=cy+Math.sin(pa)*bw;
  var bx2=cx-Math.cos(pa)*bw,by2=cy-Math.sin(pa)*bw;
  ctx.beginPath();ctx.moveTo(bx1+1,by1+1);ctx.lineTo(nx+1,ny+1);ctx.lineTo(bx2+1,by2+1);
  ctx.closePath();ctx.fillStyle='rgba(0,0,0,0.35)';ctx.fill();
  ctx.beginPath();ctx.moveTo(bx1,by1);ctx.lineTo(nx,ny);ctx.lineTo(bx2,by2);
  ctx.closePath();ctx.fillStyle='#F0F4F2';ctx.fill();
  ctx.beginPath();ctx.arc(cx,cy,8,0,2*Math.PI);ctx.fillStyle='#1e2823';ctx.fill();
  ctx.strokeStyle='#F0F4F2';ctx.lineWidth=2;ctx.stroke();
  ctx.beginPath();ctx.arc(cx,cy,3,0,2*Math.PI);ctx.fillStyle='#F0F4F2';ctx.fill();
}

export function drawChart(c,data){
  if(!c)return;
  var ctx=c.getContext('2d');var dpr=window.devicePixelRatio||1;
  var W=c.parentElement.clientWidth,H=c.parentElement.clientHeight;
  if(W===0||H===0)return;
  c.style.width=W+'px';c.style.height=H+'px';c.width=W*dpr;c.height=H*dpr;
  ctx.scale(dpr,dpr);ctx.clearRect(0,0,W,H);
  var n=data.length;if(n<2)return;
  var pad={l:38,r:44,t:14,b:20},gW=W-pad.l-pad.r,gH=H-pad.t-pad.b;

  var temps=[],hums=[],eco2s=[];
  for(var i=0;i<n;i++){
    if(data[i].t!==null&&data[i].t!==undefined)temps.push(data[i].t);
    if(data[i].h!==null&&data[i].h!==undefined)hums.push(data[i].h);
    if(data[i].c!==null&&data[i].c!==undefined)eco2s.push(data[i].c);
  }
  if(!temps.length||!hums.length)return;

  var minT=Math.min.apply(null,temps)-1,maxT=Math.max.apply(null,temps)+1;
  var minH=Math.min.apply(null,hums)-2, maxH=Math.max.apply(null,hums)+2;
  var minC=eco2s.length?Math.min.apply(null,eco2s)-50:400;
  var maxC=eco2s.length?Math.max.apply(null,eco2s)+50:2000;

  // Background
  ctx.fillStyle='rgba(0,0,0,0.2)';ctx.fillRect(pad.l,pad.t,gW,gH);

  // Grid
  ctx.strokeStyle='rgba(255,255,255,0.06)';ctx.lineWidth=1;
  for(var g=0;g<=4;g++){var gy=pad.t+gH*(g/4);ctx.beginPath();ctx.moveTo(pad.l,gy);ctx.lineTo(W-pad.r,gy);ctx.stroke();}

  // Y-axis labels
  ctx.font='bold 9px sans-serif';ctx.textBaseline='middle';
  ctx.fillStyle='#FF5252';ctx.textAlign='right';
  for(var g=0;g<=4;g++){var val=maxT-(maxT-minT)*(g/4);ctx.fillText(val.toFixed(0)+'°',pad.l-4,pad.t+gH*(g/4));}
  ctx.fillStyle='#42A5F5';ctx.textAlign='left';
  for(var g=0;g<=4;g++){var val=maxH-(maxH-minH)*(g/4);ctx.fillText(val.toFixed(0)+'%',W-pad.r+4,pad.t+gH*(g/4));}

  // Linha suave
  function drawLine(key,min,max,col){
    var pts=[];
    for(var i=0;i<n;i++){
      var v=data[i][key];if(v===null||v===undefined)continue;
      pts.push({x:pad.l+i*(gW/(n-1)),y:pad.t+gH*(1-(v-min)/(max-min))});
    }
    if(pts.length<2)return;
    var gr=ctx.createLinearGradient(0,pad.t,0,pad.t+gH);gr.addColorStop(0,col+'30');gr.addColorStop(1,col+'02');
    ctx.fillStyle=gr;ctx.beginPath();ctx.moveTo(pts[0].x,pad.t+gH);
    for(var i=0;i<pts.length;i++){
      if(i===0)ctx.lineTo(pts[i].x,pts[i].y);
      else{var xc=(pts[i].x+pts[i-1].x)/2;ctx.quadraticCurveTo(pts[i-1].x,pts[i-1].y,xc,(pts[i].y+pts[i-1].y)/2);}
    }
    ctx.lineTo(pts[pts.length-1].x,pts[pts.length-1].y);ctx.lineTo(pts[pts.length-1].x,pad.t+gH);ctx.closePath();ctx.fill();
    ctx.strokeStyle=col;ctx.lineWidth=2;ctx.lineJoin='round';ctx.lineCap='round';
    ctx.beginPath();ctx.moveTo(pts[0].x,pts[0].y);
    for(var i=1;i<pts.length;i++){var xc=(pts[i].x+pts[i-1].x)/2;ctx.quadraticCurveTo(pts[i-1].x,pts[i-1].y,xc,(pts[i].y+pts[i-1].y)/2);}
    ctx.lineTo(pts[pts.length-1].x,pts[pts.length-1].y);ctx.stroke();
    var last=pts[pts.length-1];ctx.beginPath();ctx.arc(last.x,last.y,3,0,2*Math.PI);ctx.fillStyle=col;ctx.fill();
  }

  drawLine('t',minT,maxT,'#FF5252');
  drawLine('h',minH,maxH,'#42A5F5');
  if(eco2s.length>1)drawLine('c',minC,maxC,'#FFA726');

  // Legend
  ctx.font='bold 8px sans-serif';ctx.textAlign='left';
  ctx.fillStyle='#FF5252';ctx.fillRect(pad.l,H-12,10,3);ctx.fillText('Temp',pad.l+14,H-10);
  ctx.fillStyle='#42A5F5';ctx.fillRect(pad.l+60,H-12,10,3);ctx.fillText('Hum',pad.l+74,H-10);
  if(eco2s.length>1){ctx.fillStyle='#FFA726';ctx.fillRect(pad.l+115,H-12,10,3);ctx.fillText('eCO2',pad.l+129,H-10);}
}

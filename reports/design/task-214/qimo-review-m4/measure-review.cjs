const fs=require('fs'),path=require('path');
const WT="/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796562406690_9/worktree", D="/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796562406690_9/worktree/reports/design/task-214/qimo-review-m4";
const {PNG}=require(WT+'/node_modules/pngjs');
const lum=c=>{const f=v=>{v/=255;return v<=0.03928?v/12.92:Math.pow((v+0.055)/1.055,2.4);};return 0.2126*f(c[0])+0.7152*f(c[1])+0.0722*f(c[2]);};
const cr=(a,b)=>{const l1=lum(a),l2=lum(b);return +((Math.max(l1,l2)+0.05)/(Math.min(l1,l2)+0.05)).toFixed(2);};
const hsl=c=>{const r=c[0]/255,g=c[1]/255,b=c[2]/255,mx=Math.max(r,g,b),mn=Math.min(r,g,b),l=(mx+mn)/2;const s=mx===mn?0:(mx-mn)/(1-Math.abs(2*l-1));return{s:+(s*100).toFixed(1),l:+(l*100).toFixed(1)};};
const out={};
const f=PNG.sync.read(fs.readFileSync(path.join(D,'f-vignette-over-vs-under.png')));
const px=(p,x,y)=>{const i=(y*p.width+x)*4;return [p.data[i],p.data[i+1],p.data[i+2]];};
function redStat(x0,x1){let n=0,s=[0,0,0];for(let y=0;y<f.height;y++)for(let x=x0;x<x1;x++){const c=px(f,x,y);if(c[0]>170&&c[1]<130&&c[2]>50&&c[2]<150){n++;s[0]+=c[0];s[1]+=c[1];s[2]+=c[2];}}return{n,mean:s.map(v=>Math.round(v/n))};}
function patch(x,y){let s=[0,0,0];for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){const c=px(f,x+dx,y+dy);s[0]+=c[0];s[1]+=c[1];s[2]+=c[2];}return s.map(v=>Math.round(v/9));}
const L=redStat(0,710), R=redStat(720,1420);
const padL=patch(121,141), padR=patch(831,141);
out.vignette={ over:{redPixels:L.n,redMean:L.mean,pad:padL,contrastRedVsPad:cr(L.mean,padL)}, under:{redPixels:R.n,redMean:R.mean,pad:padR,contrastRedVsPad:cr(R.mean,padR)} };
const n=PNG.sync.read(fs.readFileSync(path.join(D,'e-narrow-640x900.png')));
const near=(c,t)=>Math.abs(c[0]-t[0])<26&&Math.abs(c[1]-t[1])<26&&Math.abs(c[2]-t[2])<26;
const targets={progress:[240,160,32],accent:[138,107,255],danger:[255,84,112],success:[46,204,113],ring:[62,72,114]};
out.narrow={battlefieldRect:{x:195,y:55,w:237,h:545},counts:{}};
for(const k of Object.keys(targets)){let c=0;for(let y=55;y<600;y++)for(let x=195;x<432;x++){if(near(px(n,x,y),targets[k]))c++;}out.narrow.counts[k]=c;}
const S=PNG.sync.read(fs.readFileSync(path.join(WT,'reports/weak-model/task-213-composed-walk-claude-code.png')));
let cl=0,cs=0,cn=0;for(let y=0;y<64;y++)for(let x=128;x<192;x++){const i=(y*S.width+x)*4;if(S.data[i+3]===255){const c=[S.data[i],S.data[i+1],S.data[i+2]];cl+=lum(c);cs+=hsl(c).s;cn++;}}
out.character={frame:'row0/col2',opaquePixels:cn,meanLum:+(cl/cn).toFixed(4),meanSat:+(cs/cn).toFixed(1)};
const envMax=['#3e4872','#3a4676','#36406c','#50465c','#3c4773'].map(h=>{const c=[parseInt(h.slice(1,3),16),parseInt(h.slice(3,5),16),parseInt(h.slice(5,7),16)];return{hex:h,lum:+lum(c).toFixed(4),...hsl(c)};});
out.envBrightest=envMax;
const outline=[0x20,0x0c,0x0d],pad=[0x16,0x1a,0x30],heath=[0x1a,0x21,0x40];
out.outlineContrast={vsPad:cr(outline,pad),vsHeath:cr(outline,heath)};
const sl=[0x18,0x1d,0x36],wd=[0x3b,0x33,0x46];
out.queuedDetail={slabVsPad:cr(sl,pad),postVsPad:cr(wd,pad),slabVsHeath:cr(sl,heath)};
console.log(JSON.stringify(out,null,1));
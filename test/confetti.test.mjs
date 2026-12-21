import test from 'node:test';
import assert from 'node:assert/strict';
import {analyse} from '../app/core/confetti.js';
import {makeGrid} from '../app/core/progress-grid.js';
import * as db from '../app/local/idb.js';
import {mount} from './mount.mjs';
test('orthogonal metrics on known symbols',()=>{
  const uniform=analyse('A A\nA A').total;
  assert.equal(uniform.switches,0);
  assert.equal(uniform.entropy,0);
  assert.equal(uniform.small,0);
  const check=analyse('A B\nB A').total;
  assert.equal(check.switches,1);
  assert.equal(check.entropy,1);
  assert.equal(check.small,1);
  assert.equal(analyse('A A\nB B').total.switches,.5);
  assert.equal(analyse('A A B\nA A B').total.small,1/3);
});
test('unequal edges, blank and unknown denominators',()=>{
  const grid=makeGrid(3,2,2,2);
  const chart=analyse('A A B\n? . C',grid);
  assert.equal(chart.sections[0].coverage,2/3);
  assert.equal(chart.sections[1].switches,1);
  grid.cells[1]=null;
  assert.equal(analyse('A A B\n? . C',grid).total.edges,1);
  assert.equal(analyse('? .').total.switches,null);
  assert.equal(analyse(''),null);
  assert.throws(()=>analyse('x '.repeat(100001)));
  assert.throws(()=>analyse('A B\nC'));
});

test('confetti preview requires a full-size local shop original, including direct navigation',async()=>{
  const m=await mount({width:320});
  const p=await m.seed({title:'Chart',colors:77,status:'received',cover_hifi:3,cover:'own-kept.jpg',
    covers:JSON.stringify(['own-kept.jpg','kit-full2.jpg','kit-full3.jpg','https://shop.example/kit-full3.jpg'])});
  m.files.set('covers/own-kept.jpg','personal');
  m.files.set('covers/kit-full2.jpg','old');
  await m.go('#/p/'+p.id);
  assert.equal(m.find('[data-go="#/chart/'+p.id+'"]'),null);
  await m.go('#/chart/'+p.id);
  assert.match(m.text(),/full-size shop picture/);
  assert.equal(m.find('#symbols'),null);
  assert.equal(m.find('#render-preview'),null);
  m.files.set('covers/kit-full3.jpg','original');
  await m.go('#/p/'+p.id);
  assert.equal(m.find('[data-go="#/chart/'+p.id+'"]'),null);
  await m.go('#/chart/'+p.id);
  assert.match(m.text(),/at least two distinct colour swatches/);
  assert.equal(m.find('#render-preview'),null);
  const codes=[{code:'310',hex:'000000'},{code:'B5200',hex:'FFFFFF'},{code:'L3746'}];
  await db.put('projects',{...await db.get('projects',p.id),local_legend:{confirmed:true,codes}});
  await m.go('#/p/'+p.id);
  assert.ok(m.find('[data-go="#/chart/'+p.id+'"]'));
});

test('confetti help follows the selected measure and Back closes only help',async t=>{
  const m=await mount({width:320});
  const p=await m.seed({title:'Sample & test',status:'received',cover:'sample-full3.jpg'});
  m.files.set('covers/sample-full3.jpg','original');
  const codes=[{code:'310',hex:'000000'},{code:'B5200',hex:'FFFFFF'}];
  await db.put('projects',{...await db.get('projects',p.id),local_legend:{confirmed:true,codes}});

  // Supply a 24 × 20 checkerboard through the image and canvas APIs missing from the test DOM.
  const get=m.document.getElementById, create=m.document.createElement;
  t.mock.method(m.document,'getElementById',id=>{
    const el=get(id);
    if (id==='render-preview') Object.assign(el,{isConnected:true,naturalWidth:216,naturalHeight:180,decode:async()=>{}});
    if (id==='chart-result') {
      el.before=()=>{};
      const find=el.querySelector.bind(el);
      el.querySelector=selector=>{
        const node=find(selector);
        if (selector==='#placer') node.value='3';
        if (selector==='.confetti-render') node.prepend=node.appendChild;
        if (selector==='.confetti-map') {
          node.children=node.querySelectorAll('button');
          for (const button of node.children) button.firstElementChild=button.firstChild;
        }
        return node;
      };
    }
    return el;
  });
  t.mock.method(m.document,'createElement',tag=>tag!=='canvas'?create(tag):{
    getContext:()=>({drawImage(){},getImageData(x,y,w,h){
      const data=new Uint8ClampedArray(w*h*4);
      for (let i=0;i<w*h;i++) {
        data[4*i]=(Math.floor(i%w/9)+Math.floor(i/w/9))%2*255;
        data[4*i+3]=255;
      }
      return {data};
    }})
  });
  await m.go('#/chart/'+p.id);
  const button=m.find('#chart-help-button'), dialog=m.find('#chart-help');
  assert.equal(button.hidden,false);
  dialog.showModal=()=>{dialog.open=true;};
  dialog.close=()=>{dialog.open=false;};
  assert.equal(m.find('#metric-help'),null);
  assert.doesNotMatch(m.find('#chart-result').textContent,/Reading the map|Diagonals/);
  m.find('.confetti-map button').click();
  m.all('.confetti-metrics button')[2].click();
  button.click();
  assert.equal(dialog.open,true);
  assert.equal(m.find('#chart-meaning').textContent,'Horizontal');
  assert.match(m.find('#chart-definition').textContent,/across rows/);
  assert.match(dialog.textContent,/24 × 20 drill grid/);
  assert.equal(m.find('[data-placing]').hidden,false);
  history.back();
  assert.equal(dialog.open,false);
  assert.equal(m.document.activeElement,button);
  assert.equal(m.find('.confetti-map button').getAttribute('aria-pressed'),'true');
  m.all('.confetti-metrics button')[4].click();
  button.click();
  assert.equal(m.find('[data-placing]').hidden,true);
  assert.match(m.find('#chart-definition').textContent,/saved colour count/);
  dialog.querySelector('button').click();
  assert.equal(button.getAttribute('aria-expanded'),'false');
  assert.equal(location.hash,'#/chart/'+p.id);
});

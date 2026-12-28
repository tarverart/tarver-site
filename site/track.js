/* tarverart.com: first party counts. Rules and how to read them: TRACKING.md.
   Sends three kinds of event to our own Worker (/_ev), nothing else and nowhere else:
     land  once per visit (browser tab session), on the first page shown
     <tap> a real tap on any element with data-track="<name>", at most once per name per page view (Buy is data-track="buy")
     paid  when /thank-you/ loads after checkout, with the tags Stripe passes back
   Nothing is sent from the "page not found" page.
   Each event carries only: event, page path, utm_source, utm_medium, utm_campaign, and whether this device is ours.
   No cookies are sent with an event, and nothing that identifies a person. The time is added by the Worker.
   This script only reads the visit's tags (sessionStorage tarver.utm, kept by site.js); it never changes them. */
(function(){
'use strict';
var ENDPOINT='/_ev';
var HOSTS={'tarverart.com':1,'www.tarverart.com':1};
var doc=document,page=(doc.body&&doc.body.getAttribute('data-page'))||'';
function store(kind){try{return window[kind]}catch(e){return null}}
function get(kind,k){var s=store(kind);try{return s?s.getItem(k):null}catch(e){return null}}
function set(kind,k,v){var s=store(kind);try{if(s)s.setItem(k,v)}catch(e){}}
function del(kind,k){var s=store(kind);try{if(s)s.removeItem(k)}catch(e){}}
function query(){try{return new URLSearchParams(location.search)}catch(e){return null}}

/* Our own devices: ?us=1 marks this browser as ours, ?us=0 clears it.
   The site answers at both tarverart.com and www.tarverart.com, and localStorage is separate for each, so a mark kept only there is
   missing at the other address. The mark is therefore also a cookie, tarver_us, that both addresses can read. The Worker sets it
   (see mark() below) because Safari deletes what a script stores after a week without a visit, but keeps a cookie set by the server.
   Only a browser that opened ?us= ever gets this cookie. localStorage covers this page until the cookie arrives, and older marks. */
var q=query(),flag=q&&q.get('us');
if(flag==='1')set('localStorage','tarver.us','1');else if(flag==='0')del('localStorage','tarver.us');
function isUs(){
 if(flag==='1'||flag==='0')return +flag;
 var m=null;try{m=/(?:^|;\s*)tarver_us=([01])(?:;|$)/.exec(doc.cookie)}catch(e){}
 return m?+m[1]:get('localStorage','tarver.us')==='1'?1:0}

/* Only the live site counts: never previews, localhost or automated browsers. */
if(!HOSTS[location.hostname])return;
if(navigator.webdriver)return;

/* Ask the Worker to set the mark's cookie. This is the one request that may carry or receive cookies. */
function mark(v){try{fetch(ENDPOINT+'?us='+v,{method:'POST',keepalive:true,credentials:'same-origin'}).catch(function(){})}catch(e){}}
if(flag==='1'||flag==='0')mark(flag);

/* The "page not found" page is not a visit. Its tags stay with the visit, so the next real page counts as the landing. */
if(page==='notfound')return;

function tags(src){return {s:src.utm_source||'',m:src.utm_medium||'',c:src.utm_campaign||''}}
/* The visit's tags, as site.js kept them. If site.js has not kept any, the address bar's own tags. */
function visitTags(){var t=null;try{t=JSON.parse(get('sessionStorage','tarver.utm')||'null')}catch(e){}
 if(t&&typeof t==='object')return tags(t);
 var o={};if(q)['utm_source','utm_medium','utm_campaign'].forEach(function(k){var v=q.get(k);if(v)o[k]=v});return tags(o)}
/* The tags in this page's own address: on /thank-you/ these are the ones Stripe passed back. */
function addressTags(){var o={};if(q)['utm_source','utm_medium','utm_campaign'].forEach(function(k){var v=q.get(k);if(v)o[k]=v});return tags(o)}

function send(event,t){
 var body=JSON.stringify({e:event,p:location.pathname,s:t.s,m:t.m,c:t.c,us:isUs()});
 /* keepalive lets the event finish while the page goes on to checkout; credentials omit sends no cookies */
 try{if(window.fetch){fetch(ENDPOINT,{method:'POST',body:body,keepalive:true,credentials:'omit',headers:{'Content-Type':'text/plain'}}).catch(function(){});return}}catch(e){}
 try{if(navigator.sendBeacon)navigator.sendBeacon(ENDPOINT,body)}catch(e){}}

/* How this page was opened: a reload or Back and Forward is not a new arrival. */
function navType(){try{var n=performance.getEntriesByType('navigation')[0];return n?n.type:'navigate'}catch(e){return 'navigate'}}

/* Taps: one listener for the whole page, so any element with data-track counts with no new code.
   Capture phase, so it hears the tap before the element's own handler (Buy's reaction) runs. */
var tapped={};
doc.addEventListener('click',function(ev){
 if(!ev.isTrusted)return; /* a real tap or click, never a script's */
 var el=ev.target&&ev.target.closest?ev.target.closest('[data-track]'):null;if(!el)return;
 var name=el.getAttribute('data-track');
 if(!/^[a-z0-9_]{1,32}$/.test(name)||name==='land'||name==='paid')return;
 if(tapped[name])return;tapped[name]=1; /* a double tap counts once */
 send(name,visitTags())},true);

/* Landing and paid wait until the page is really shown: a page the browser loads ahead of a click is not a visit. */
function shown(){
 if(page==='thanks'){
  if(navType()==='navigate')send('paid',addressTags());
  set('sessionStorage','tarver.landed','1');return} /* arriving back from checkout is not a new visit */
 if(get('sessionStorage','tarver.landed'))return;
 set('sessionStorage','tarver.landed','1');
 send('land',visitTags())}
if(doc.prerendering)doc.addEventListener('prerenderingchange',shown,{once:true});else shown();
})();

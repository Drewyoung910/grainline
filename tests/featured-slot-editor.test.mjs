import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as limits from "../src/lib/sellerProfileLimits.ts";
import * as events from "../src/lib/formDraftChange.ts";

function nodes(n) {
  if (Array.isArray(n)) return n.flatMap(nodes);
  return n?.props ? [n, ...nodes(n.props.children)] : [];
}

// Run the profile and actual editor, picker and save-delta parser. Only
// return synthetic owner rows. No account, storage or DB is accessed.
function fixture(saved, archived = []) {
  const toggles=[], ownerReads=[], pages=[];
  const owner = {me:{id:"maker"},seller:{id:"shop",userId:"maker"}};
  const state = {sellerOwnerProfileEditorState:async()=>({
    displayName:"Maple",faqs:[],featuredListingIds:saved,
  })};
  const drafts = loadWithStubs("src/lib/sellerProfileDrafts.ts",{
    "@/lib/sellerProfileLimits":limits, "@/lib/sellerOwnerPrivateAccess":{
      toggleSellerOwnerFeaturedListing: async(_tx,{listingId})=>{
        toggles.push(listingId);
        return {applied:true,featured:!saved.includes(listingId)};
      },
    },
  });
  let active=[], publicIds=[];
  const ownerState = async (actor,id) => {
    assert.equal(actor,"maker");
    ownerReads.push(id);
    return id==="missing" ? null : {id,sellerId:"shop",title:"Own "+id,
      archivedAt:archived.includes(id) ? new Date("2026-12-31T00:00:00Z") : null};
  };
  const Page = loadWithStubs("src/app/dashboard/profile/page.tsx",{
    "@clerk/nextjs/server":{auth:async()=>({userId:"local"})},
    "@prisma/client":{ListingStatus:{ACTIVE:"ACTIVE"}},
    "@/lib/ensureSeller":{ensureSeller:async()=>owner,ensureSellerForAuthenticatedClerkId:async()=>owner},
    "@/lib/sellerOwnerPrivateAccess":state,
    "@/lib/sellerProfileLimits":limits,
    "@/lib/listingOwnerAccess":{
      listingOwnerSummaryRows:async()=>active.map(id=>({id,title:"Piece "+id,photos:[]})),
      listingOwnerActionState:ownerState,
    },
    "@/lib/sellerProfilePublicAccess":{sellerPublicListingCards:async(actor,ids)=>{
      assert.equal(actor,"maker");
      pages.push(ids.length);
      return ids.filter(id=>publicIds.includes(id)).map(listingId=>({listingId}));
    }},
    "@/components/FeaturedListingEditor":{default:"editor"},
  }).default;
  let chosen, changed, key, editor;
  const Picker=loadWithStubs("src/components/ListingPicker.tsx").default;
  const Editor=loadWithStubs("src/components/FeaturedListingEditor.tsx",{
    react:{
      useRef:current=>({current}),
      useState:initial=>[chosen??=initial, next=>{
        chosen=typeof next==="function"?next(chosen):next;
        changed=true;
      }],
    },
    "react-dom":{useFormStatus:()=>({pending:false})},
    "@/components/ListingPicker":{default:Picker},
    "@/lib/formDraftChange":events, "@/lib/sellerProfileLimits":limits,
  }).default;
  async function refresh(visible, rows=visible) {
    publicIds=visible;
    active=rows;
    const tree=await Page({searchParams:Promise.resolve({})});
    editor=nodes(tree).find(node=>node.type==="editor");
    assert.ok(editor,"The maker needs controls to remove previously saved picks");
    if (editor.key!==key) chosen=undefined;
    key=editor.key;
    return view();
  }
  function view(){
    let parts, passes=0;
    do {
      assert.ok(++passes<4,"selection should settle");
      changed=false;
      parts=Editor(editor.props).props.children;
    } while(changed);
    const [hidden,count,picker]=parts;
    const rendered=nodes(Picker(picker.props));
    const labels=rendered.filter(node=>node.type==="span").map(node=>node.props.children);
    const boxes=rendered.filter(node=>node.type==="input").map(n=>n.props);
    const form=new FormData();
    form.set(hidden.props.name,hidden.props.value);
    for(const box of boxes) if(box.checked&&!box.disabled) form.append(box.name,box.value);
    const read=drafts.readSellerProfileDrafts(form);
    assert.equal(read.ok,form.getAll("featuredListingIds").length<=limits.SELLER_FEATURED_LISTING_LIMIT);
    return {
      count:count.props.children.join(""),boxes,labels,
      selected:form.getAll("featuredListingIds"),
      rows:editor.props.listings,changes:read.drafts,refusal:read.error,
    };
  }
  function toggle(id){
    const box=view().boxes.find(b=>b.value===id);
    assert.ok(box&&!box.disabled,"Cannot toggle "+id);
    box.onChange({target:{checked:!box.checked}});
  }
  return {refresh,view,toggle,toggles,ownerReads,pages,
    save:()=>drafts.saveSellerProfileDrafts({},{
      sellerProfileId:"shop",drafts:view().changes,saved:{faqs:[],featuredListingIds:saved},
    })};
}

const six=["a","b","c","d","e","f"];

test("two archived picks do not consume slots or become extra toggles when changing a live pick",async()=>{
  const f=fixture(six,["b","d"]);
  const view=await f.refresh(["a","c","new"]);
  assert.deepEqual(view.rows.map(row=>row.id),["a","c","new","e","f"]);
  assert.equal(view.count,"4 of 6 chosen");
  assert.deepEqual(view.selected,["a","c","e","f"]);
  assert.deepEqual(view.changes.listingsToUnfeature,[]);
  await f.save();
  assert.deepEqual(f.toggles,[],"a profile-only save should not change any selections");
  f.toggle("a");
  f.toggle("new");
  assert.deepEqual(f.view().changes.listingsToUnfeature,["a"]);
  await f.save();
  assert.deepEqual(f.toggles,["a","new"]);
});

test("archived rows beside a missing reference preserve the right titles and removal controls",async()=>{
  const f=fixture(["b","missing","d","f"],["b","d"]);
  const view=await f.refresh([]);
  assert.deepEqual(view.rows.map(x=>[x.id,x.title]),[
    ["missing","Unavailable listing"],["f","Own f"],
  ]);
  f.toggle("missing");
  await f.save();
  assert.deepEqual(f.toggles,["missing"]);
});

test("six hidden saved picks stay counted, submitted and removable during a shop absence",async()=>{
  const f=fixture(six);
  const view=await f.refresh([],six);
  assert.equal(view.count,"6 of 6 chosen");
  assert.deepEqual(view.selected,six);
  assert.ok(view.boxes.every(box=>box.checked&&!box.disabled));
  await f.save();
  assert.deepEqual(f.toggles,[]);
  f.toggle("b");
  assert.equal(f.view().count,"5 of 6 chosen");
  assert.ok(f.view().boxes.find(b=>b.value==="b").disabled);
  await f.save();
  assert.deepEqual(f.toggles,["b"]);
});

test("a temporarily unavailable slot must be explicitly removed before its replacement",async()=>{
  const f=fixture(six);
  const visible=["a","b","c","d","e","new"];
  const view=await f.refresh(visible,[...visible,"f"]);
  assert.ok(view.boxes.find(b=>b.value==="new").disabled);
  assert.equal(view.count,"6 of 6 chosen");
  f.toggle("f");
  f.toggle("new");
  assert.deepEqual(f.view().changes.listingsToUnfeature,["f"]);
  assert.deepEqual(f.view().changes.listingsToFeature,["new"]);
  await f.save();
  assert.deepEqual(f.toggles,["f","new"]);
});

test("a missing saved pick remains removable even with zero active rows and no owner details",async()=>{
  const f=fixture(["missing"]);
  const view=await f.refresh([]);
  assert.equal(view.rows[0].title,"Unavailable listing");
  assert.equal(view.rows[0].photoUrl,null);
  f.toggle("missing");
  assert.deepEqual(f.view().changes.listingsToUnfeature,["missing"]);
});

test("saved picks survive hiding, unselected drafts disappear, and neither silently re-selects",async()=>{
  const f=fixture(["a"]);
  await f.refresh(["a","b","c"]);
  f.toggle("b");
  const hidden=await f.refresh(["c"]);
  assert.deepEqual(hidden.selected,["a"]);
  f.toggle("a");
  const returned=await f.refresh(["a","b","c"]);
  assert.deepEqual(returned.selected,[]);
  assert.deepEqual(returned.changes.listingsToUnfeature,["a"]);
  assert.deepEqual(returned.changes.listingsToFeature,[]);
});

test("a legacy repeated ID uses one slot and a single owner read per hidden piece",async()=>{
  const f=fixture(["a","b","a","b","c","d"]);
  const view=await f.refresh(["a","c","d","e"]);
  assert.equal(view.count,"4 of 6 chosen");
  assert.equal(view.boxes.filter(b=>b.value==="b").length,1);
  assert.deepEqual(f.ownerReads,["b"]);
  assert.ok(!view.boxes.find(b=>b.value==="e").disabled);
  await f.save();
  assert.deepEqual(f.toggles,[]);
});

test("public option lookup stays in batches of 100 and does not read saved active details again",async()=>{
  const ids=Array.from({length:202},(_,i)=>"listing"+i);
  const f=fixture(["listing201"]);
  const view=await f.refresh(ids);
  assert.deepEqual(f.pages,[100,100,2]);
  assert.deepEqual(f.ownerReads,[]);
  assert.deepEqual(view.selected,["listing201"]);
});

test("temporary loss of public eligibility and its return never toggle a saved selection",async()=>{
  const f=fixture(["a","b"]);
  for (const visible of [["a","b"],[],["a"],["a","b"]]) {
    const view=await f.refresh(visible,["a","b"]);
    assert.deepEqual(view.selected.toSorted(),["a","b"]);
    assert.equal(view.count,"2 of 6 chosen");
    await f.save();
  }
  assert.deepEqual(f.toggles,[]);
});

test("legacy over-limit choices remain visible and removable without truncation",async()=>{
  const f=fixture([...six,"extra"]);
  const view=await f.refresh(["a","replacement"]);
  assert.equal(view.selected.length,7);
  assert.match(view.refusal,/up to 6 listings/);
  assert.ok(view.boxes.find(box=>box.value==="replacement").disabled);
  f.toggle("extra");
  assert.equal(f.view().count,"6 of 6 chosen");
  await f.save();
  assert.deepEqual(f.toggles,["extra"]);
});

test("only checked unavailable picks tell the maker to uncheck the tile",async()=>{
  const f=fixture(["a","b"]);
  const view=await f.refresh([],["a","b"]);
  const instructions=labels=>labels.filter(label=>typeof label==="string"&&/uncheck to remove/i.test(label));
  assert.equal(instructions(view.labels).length,2);
  f.toggle("a");
  const after=f.view();
  assert.equal(instructions(after.labels).length,1);
  assert.ok(after.labels.includes("Currently unavailable"));
  assert.deepEqual(after.selected,["b"]);
  assert.ok(after.boxes.find(box=>box.value==="a").disabled);
});

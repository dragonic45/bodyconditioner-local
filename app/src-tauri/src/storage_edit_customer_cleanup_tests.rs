#[test]
fn customer_cleanup_sales_manifest_preserves_identity_and_resumes_only_with_current_plan() {
    use crate::storage_edits::{self, Edit};
    let _session = storage_edits::test_session();
    let fixture=Fixture::new(); fixture.schedule().apply_pending().unwrap(); let state=fixture.load();
    let login=|id: &str, role: &str| storage_edits::observe("app-session-status", &json!({
        "authenticated":true,"state":"active","actor":{"staffId":id,"storeId":"shop","role":role,"employmentState":"active"},
        "idleDeadline":(chrono::Utc::now()+chrono::Duration::minutes(10)).to_rfc3339()}));
    login("original-worker","therapist");
    let original=Edit { id:"71111111-1111-4111-8111-111111111111".into(),kind:"sale-record".into(),database:"body-conditioner-test".into(),
        actor_id:"original-worker".into(),store_id:"shop".into(),window_id:"main".into(),created_at:chrono::Utc::now().to_rfc3339(),
        payload:json!({"args":[{"customerId":"customer","id":"SALE-EXPLICIT","intentId":"original-intent","note":"SELECTED-NOTE",
            "reasonNote":"SELECTED-REASON","originalEntryId":"ORIGINAL-KEEP","quantity":3,"internalSaleAmount":45000,
            "consumptionValue":7000,"unreceivedOther":"PRESERVE-OTHER"}],"deviceId":"original-pc"}) };
    let first=storage_edits::stage(&state,original.clone()).unwrap();
    let mut recovered=original.clone(); recovered.id="72222222-2222-4222-8222-222222222222".into();
    let recovered_receipt=storage_edits::stage(&state,recovered.clone()).unwrap();
    storage_edits::acknowledge(&state,recovered_receipt.clone(),json!({"id":recovered.id,"digest":recovered_receipt["digest"],
        "workspaceId":recovered_receipt["workspaceId"],"database":original.database,"durability":"strict"})).unwrap();
    let mut retained=original.clone(); retained.id="73333333-3333-4333-8333-333333333333".into();
    let retained_receipt=storage_edits::stage(&state,retained.clone()).unwrap(); storage_edits::retain_unapplied(&state,retained_receipt.clone(),true).unwrap();
    let mut unsent=original.clone(); unsent.id="74444444-4444-4444-8444-444444444444".into();
    unsent.payload["args"][0]["note"]=json!("UNRECEIVED-NOTE"); storage_edits::stage(&state,unsent.clone()).unwrap();
    let workspace=state.edit_workspace().unwrap();
    let path=state.control_root.join("encrypted-edits").join(&workspace).join(format!("{}.json",original.id));
    let before=fs::read(&path).unwrap(); let unsent_path=path.with_file_name(format!("{}.json",unsent.id)); let unsent_before=fs::read(&unsent_path).unwrap();
    let expected=json!({"actorId":"current-manager","storeId":"shop","realmId":"demo-cleanup"});
    let request=|id: &str| json!({"action":"status","requestId":id,"storeId":"shop","customerId":"customer"});
    let target_hash=format!("sha256:{}","a".repeat(43)); let field_hash=format!("sha256:{}","b".repeat(43));
    let authority=|id: &str| json!({"ok":true,"contractVersion":1,"realmId":"demo-cleanup","storeId":"shop","syntheticDataOnly":true,"realCustomerDataAllowed":false,
        "data":{"requestId":id,"customerId":"customer","receipt":{"requestId":id,"storeId":"shop","customerId":"customer",
            "targetHash":target_hash,"status":"partial","recordRevision":2,"serverSeq":3,"summary":{"processedCount":0,"pendingCount":2}}}});
    let plan=|edit: &Edit, id: &str, field: &str| {
        let mut projection=serde_json::to_value(edit).unwrap(); projection["payload"]["args"][0][field]=Value::Null;
        json!({"state":"projected","evidenceSource":"pc-request-manifest","projection":projection,
            "selections":[{"requestId":id,"requestHash":target_hash,"cleanupTargetHash":target_hash,"customerId":"customer",
                "storeName":"salesLedgerEntries","recordId":"SALE-EXPLICIT","field":field,"revision":1,"targetHash":field_hash}],
            "changes":[{"path":["payload","args",0,field],"targetHash":field_hash,"normalization":"identity"}]})
    };
    login("current-manager","director");
    for invalid in ["request", "financial", "source"] {
        assert!(storage_edits::clean_customer_copies_with_context(&state,&original.database,&expected,&request("first"),&target_hash,&authority("first"),|edit,_| {
            let mut result=authority("first"); let mut value=plan(edit,"first","note");
            if invalid=="request" { value["selections"][0]["requestId"]=json!("different-request"); }
            if invalid=="financial" { value["projection"]["payload"]["args"][0]["internalSaleAmount"]=Value::Null;
                value["changes"].as_array_mut().unwrap().push(json!({"path":["payload","args",0,"internalSaleAmount"]})); }
            if invalid=="source" { value["evidenceSource"]=json!("renderer-local-sales-proof"); }
            result["managedEditPlan"]=value; Ok(result)
        }).is_err());
        assert_eq!(fs::read(&path).unwrap(),before);
    }
    let run=|id: &str, field: &str, confirmed: bool| storage_edits::clean_customer_copies_with_context(&state,&original.database,&expected,&request(id),&target_hash,&authority(id),|edit,context| {
        assert_eq!(context["workspaceId"],first["workspaceId"]);
        let mut result=authority(id);
        if edit.id==unsent.id || !confirmed { result["managedEditPlan"]=json!({"state":"pending"}); }
        else {
            if id=="second" { assert_eq!(edit.payload["args"][0]["note"],Value::Null); assert_eq!(context["priorCleanup"]["requestId"],"first"); }
            result["managedEditPlan"]=plan(edit,id,field);
        }
        Ok(result)
    });
    let mut permissions=fs::metadata(&path).unwrap().permissions(); permissions.set_readonly(true); fs::set_permissions(&path,permissions).unwrap();
    assert!(run("first","note",true).is_err()); assert_eq!(fs::read(&path).unwrap(),before);
    let mut permissions=fs::metadata(&path).unwrap().permissions(); permissions.set_readonly(false); fs::set_permissions(&path,permissions).unwrap();
    assert!(run("first","note",false).unwrap()["items"].as_array().unwrap().iter().all(|item| item["cleanupState"]=="pending"));
    assert_eq!(fs::read(&path).unwrap(),before,"guard alone cannot erase an unconfirmed source");
    assert_eq!(run("first","note",true).unwrap()["items"].as_array().unwrap().iter().filter(|item| item["cleanupState"]=="applied").count(),3);
    let report=run("second","reasonNote",true).unwrap();
    assert_eq!(report["items"].as_array().unwrap().len(),4); assert_eq!(report["allCopiesCleaned"],false);
    assert_eq!(report["items"].as_array().unwrap().iter().filter(|item| item["cleanupState"]=="applied").count(),3);
    for (edit,receipt) in [(&original,&first),(&recovered,&recovered_receipt),(&retained,&retained_receipt)] {
        let item=report["items"].as_array().unwrap().iter().find(|item| item["id"]==edit.id).unwrap();
        assert_eq!(item["digest"],receipt["digest"]); assert_eq!(item["actorId"],edit.actor_id);
    }
    assert_eq!(fs::read(&unsent_path).unwrap(),unsent_before);
    assert_eq!(report,run("second","reasonNote",true).unwrap());
    login("original-worker","therapist");
    let list=storage_edits::list(&state,&original.database).unwrap(); let retained_list=storage_edits::retained(&state,&original.database).unwrap();
    for (edit,receipt) in [(&original,&first),(&retained,&retained_receipt)] {
        let item=list["items"].as_array().unwrap().iter().chain(retained_list["items"].as_array().unwrap())
            .find(|item| item["edit"]["id"]==edit.id).unwrap();
        let mut restored=item["edit"].clone(); restored["payload"]["args"][0]["note"]=json!("SELECTED-NOTE");
        restored["payload"]["args"][0]["reasonNote"]=json!("SELECTED-REASON");
        assert_eq!(restored,serde_json::to_value(edit).unwrap()); assert_eq!(item["receipt"]["digest"],receipt["digest"]);
        assert_eq!(item["customerDataRequestCleanup"]["state"],"applied");
    }
    assert!(storage_edits::stage(&state,original.clone()).is_err());
    assert!(storage_edits::acknowledge(&state,first.clone(),json!({"id":original.id,"digest":first["digest"],"workspaceId":first["workspaceId"],
        "database":original.database,"durability":"strict"})).is_err());
    storage_edits::invalidate();
}

#[test]
fn customer_cleanup_remaining_requests_accumulate_across_failed_copy_replacement() {
    use crate::storage_edits::{self, Edit};
    let _session = storage_edits::test_session();
    let fixture=Fixture::new(); fixture.schedule().apply_pending().unwrap(); let state=fixture.load();
    let login=|id: &str, role: &str| storage_edits::observe("app-session-status", &json!({
        "authenticated":true,"state":"active","actor":{"staffId":id,"storeId":"shop","role":role,"employmentState":"active"},
        "idleDeadline":(chrono::Utc::now()+chrono::Duration::minutes(10)).to_rfc3339()}));
    login("original-worker","therapist");
    let original=Edit { id:"81111111-1111-4111-8111-111111111111".into(),kind:"care".into(),database:"body-conditioner-test".into(),
        actor_id:"original-worker".into(),store_id:"shop".into(),window_id:"main".into(),created_at:chrono::Utc::now().to_rfc3339(),
        payload:json!({"args":["customer","visit",{"specialNote":"FIRST-NOTE","beforeNote":"SECOND-REASON",
            "quantity":2,"internalSaleAmount":50000,"unselected":"UNSENT-OTHER"}],"deviceId":"original-pc"}) };
    let first=storage_edits::stage(&state,original.clone()).unwrap();
    let mut recovered=original.clone(); recovered.id="82222222-2222-4222-8222-222222222222".into();
    let archived=storage_edits::stage(&state,recovered.clone()).unwrap();
    storage_edits::acknowledge(&state,archived.clone(),json!({"id":recovered.id,"digest":archived["digest"],"workspaceId":archived["workspaceId"],
        "database":original.database,"durability":"strict"})).unwrap();
    let mut retained=original.clone(); retained.id="83333333-3333-4333-8333-333333333333".into();
    let kept=storage_edits::stage(&state,retained).unwrap(); storage_edits::retain_unapplied(&state,kept,true).unwrap();
    let mut sale=original.clone(); sale.id="84444444-4444-4444-8444-444444444444".into(); sale.kind="sale-record".into();
    sale.payload=json!({"args":[{"customerId":"customer","note":"UNCONFIRMED-SALE","internalSaleAmount":50000}],"deviceId":"original-pc"});
    storage_edits::stage(&state,sale.clone()).unwrap();
    let expected=json!({"actorId":"current-manager","storeId":"shop","realmId":"demo-cleanup"});
    let request=|id: &str| json!({"action":"status","requestId":id,"storeId":"shop","customerId":"customer"});
    let target_hash=format!("sha256:{}","a".repeat(43));
    let authority=|id: &str| json!({"ok":true,"contractVersion":1,"realmId":"demo-cleanup","storeId":"shop","syntheticDataOnly":true,"realCustomerDataAllowed":false,
        "data":{"requestId":id,"customerId":"customer","receipt":{"requestId":id,"storeId":"shop","customerId":"customer",
            "targetHash":target_hash,"status":"partial","recordRevision":2,"serverSeq":3}}});
    let run=|id: &str, field: &str| storage_edits::clean_customer_copies_with_context(&state,&original.database,&expected,&request(id),&target_hash,&authority(id),|edit,context| {
        assert_eq!(context["workspaceId"],first["workspaceId"]);
        if edit.kind=="sale-record" { let mut result=authority(id); result["managedEditPlan"]=json!({"state":"pending"}); return Ok(result); }
        if id=="second" { assert_eq!(edit.payload["args"][2]["specialNote"],Value::Null); assert_eq!(context["priorCleanup"]["requestId"],"first"); }
        let mut result=authority(id); let mut projection=serde_json::to_value(edit).unwrap();
        projection["payload"]["args"][2][field]=Value::Null;
        result["managedEditPlan"]=json!({"state":"projected","projection":projection,"selections":[{"storeName":"careRecords","recordId":"CARE-visit","field":field}],
            "changes":[{"path":["payload","args",2,field]}]}); Ok(result)
    });
    login("current-manager","director");
    let report=run("first","specialNote").unwrap();
    assert_eq!(report["items"].as_array().unwrap().len(),4);
    let workspace=state.edit_workspace().unwrap();
    let pending=state.control_root.join("encrypted-edits").join(&workspace).join(format!("{}.json",original.id));
    let sale_path=pending.with_file_name(format!("{}.json",sale.id)); let sale_before=fs::read(&sale_path).unwrap();
    let before=fs::read(&pending).unwrap();
    let mut permissions=fs::metadata(&pending).unwrap().permissions(); permissions.set_readonly(true); fs::set_permissions(&pending,permissions).unwrap();
    assert!(run("second","beforeNote").is_err()); assert_eq!(fs::read(&pending).unwrap(),before);
    login("original-worker","therapist");
    let paused=storage_edits::list(&state,&original.database).unwrap();
    let pending_item=paused["items"].as_array().unwrap().iter().find(|item| item["edit"]["id"]==original.id).unwrap();
    assert_eq!(pending_item["customerDataRequestCleanup"]["state"],"pending");
    assert_eq!(pending_item["edit"]["payload"]["args"][2]["beforeNote"],"SECOND-REASON");
    assert!(storage_edits::stage(&state,original.clone()).is_err());
    let mut permissions=fs::metadata(&pending).unwrap().permissions(); permissions.set_readonly(false); fs::set_permissions(&pending,permissions).unwrap();
    login("current-manager","director");
    let unknown=storage_edits::clean_customer_copies_with_context(&state,&original.database,&expected,&request("second"),&target_hash,&authority("second"),|_,_| {
        let mut result=authority("second"); result["managedEditPlan"]=json!({"state":"pending"}); Ok(result)
    }).unwrap();
    assert!(unknown["items"].as_array().unwrap().iter().all(|item| item["cleanupState"]=="pending"));
    assert_eq!(fs::read(&pending).unwrap(),before,"a saved guard alone cannot erase the remaining original");
    let report=run("second","beforeNote").unwrap();
    assert!(report["items"].as_array().unwrap().iter().all(|item| item["cleanupState"]==if item["kind"]=="sale-record" {"pending"} else {"applied"}));
    assert_eq!(report,run("second","beforeNote").unwrap());
    assert_eq!(run("first","specialNote").unwrap()["items"].as_array().unwrap().iter().filter(|item| item["cleanupState"]=="applied").count(),3);
    let covered=storage_edits::clean_customer_copies_with_context(&state,&original.database,&expected,&request("covered-child"),&target_hash,&authority("covered-child"),|edit,_| {
        if edit.kind=="sale-record" { let mut result=authority("covered-child"); result["managedEditPlan"]=json!({"state":"pending"}); return Ok(result); }
        let mut result=authority("covered-child"); result["managedEditPlan"]=json!({"state":"projected","projection":edit,"alreadyCleaned":true,
            "changes":[],"selections":[{"recordId":"CARE-visit","field":"specialNote"}]}); Ok(result)
    }).unwrap();
    assert_eq!(covered["items"].as_array().unwrap().iter().filter(|item| item["cleanupState"]=="applied").count(),3);
    assert!(storage_edits::clean_customer_copies_with_context(&state,&original.database,&expected,&request("forged-sale"),&target_hash,&authority("forged-sale"),|edit,_| {
        let mut result=authority("forged-sale");
        if edit.kind=="sale-record" {
            let mut value=serde_json::to_value(edit).unwrap(); value["payload"]["args"][0]["note"]=Value::Null;
            result["managedEditPlan"]=json!({"state":"projected","projection":value,"changes":[{"path":["payload","args",0,"note"]}],
                "selections":[{"recordId":"sale"}]});
        } else { result["managedEditPlan"]=json!({"state":"unaffected"}); }
        Ok(result)
    }).is_err());
    assert_eq!(fs::read(&sale_path).unwrap(),sale_before,"renderer sales claims cannot authorize native removal");
    login("original-worker","therapist");
    let list=storage_edits::list(&state,&original.database).unwrap();
    for item in list["items"].as_array().unwrap() {
        if item["edit"]["kind"]=="sale-record" { assert_eq!(item["edit"]["payload"]["args"][0]["note"],"UNCONFIRMED-SALE"); continue; }
        assert_eq!(item["edit"]["payload"]["args"][2]["specialNote"],Value::Null);
        assert_eq!(item["edit"]["payload"]["args"][2]["beforeNote"],Value::Null);
        assert_eq!(item["edit"]["payload"]["args"][2]["quantity"],2);
        assert_eq!(item["edit"]["payload"]["args"][2]["internalSaleAmount"],50000);
        assert_eq!(item["edit"]["payload"]["args"][2]["unselected"],"UNSENT-OTHER");
        assert_eq!(item["edit"]["actorId"],"original-worker");
    }
    assert_eq!(list["items"].as_array().unwrap().iter().find(|item| item["edit"]["id"]==original.id).unwrap()["receipt"]["digest"],first["digest"]);
    assert!(storage_edits::stage(&state,original).is_err());
    storage_edits::invalidate();
}

#[test]
fn customer_cleanup_health_copies_preserve_unsent_and_resume_after_failure() {
    use crate::storage_edits::{self, Edit};
    let _session = storage_edits::test_session();
    let fixture=Fixture::new(); fixture.schedule().apply_pending().unwrap(); let state=fixture.load();
    let login=|id: &str, role: &str| storage_edits::observe("app-session-status", &json!({
        "authenticated":true,"state":"active","actor":{"staffId":id,"storeId":"shop","role":role,"employmentState":"active"},
        "idleDeadline":(chrono::Utc::now()+chrono::Duration::minutes(10)).to_rfc3339()}));
    login("original-worker","therapist");
    let original=Edit { id:"71111111-1111-4111-8111-111111111111".into(),kind:"care".into(),database:"body-conditioner-test".into(),
        actor_id:"original-worker".into(),store_id:"shop".into(),window_id:"main".into(),created_at:chrono::Utc::now().to_rfc3339(),
        payload:json!({"args":["customer","visit",{"specialNote":"SYNTHETIC-HEALTH","performedCareItems":[{"quantity":2,"listPriceSnapshot":50000}],
            "other":"UNSENT-OTHER-FIELD"}],"deviceId":"original-pc"}) };
    let first=storage_edits::stage(&state,original.clone()).unwrap();
    let mut recovered=original.clone(); recovered.id="72222222-2222-4222-8222-222222222222".into();
    let archived=storage_edits::stage(&state,recovered.clone()).unwrap();
    storage_edits::acknowledge(&state,archived.clone(),json!({"id":recovered.id,"digest":archived["digest"],"workspaceId":archived["workspaceId"],
        "database":original.database,"durability":"strict"})).unwrap();
    let mut retained=original.clone(); retained.id="73333333-3333-4333-8333-333333333333".into();
    let kept=storage_edits::stage(&state,retained).unwrap(); storage_edits::retain_unapplied(&state,kept,true).unwrap();
    let mut unsent=original.clone(); unsent.id="74444444-4444-4444-8444-444444444444".into();
    unsent.payload["args"][2]["specialNote"]=json!("DIFFERENT-UNRECEIVED"); storage_edits::stage(&state,unsent.clone()).unwrap();
    let mut other=original.clone(); other.id="75555555-5555-4555-8555-555555555555".into();
    other.payload["args"][0]=json!("other-customer"); storage_edits::stage(&state,other.clone()).unwrap();
    let expected=json!({"actorId":"current-manager","storeId":"shop","realmId":"demo-cleanup"});
    let request=json!({"action":"status","requestId":"health-cleanup","storeId":"shop","customerId":"customer"});
    let target_hash=format!("sha256:{}","a".repeat(43));
    let authority=json!({"ok":true,"contractVersion":1,"realmId":"demo-cleanup","storeId":"shop","syntheticDataOnly":true,"realCustomerDataAllowed":false,
        "data":{"requestId":"health-cleanup","customerId":"customer","receipt":{"requestId":"health-cleanup","storeId":"shop","customerId":"customer",
            "targetHash":target_hash,"status":"partial","recordRevision":2,"serverSeq":3}}});
    let plan=|value: &Edit| { let mut result=authority.clone(); let mut projection=serde_json::to_value(value).unwrap();
        projection["payload"]["args"][2]["specialNote"]=Value::Null;
        result["managedEditPlan"]=if value.payload["args"][2]["specialNote"]=="SYNTHETIC-HEALTH" {
            json!({"state":"projected","projection":projection,"selections":[{"storeName":"careRecords","recordId":"CARE-visit"}],
                "changes":[{"path":["payload","args",2,"specialNote"]}]})
        } else {json!({"state":"pending"})}; Ok(result) };
    let workspace=state.edit_workspace().unwrap();
    let pending=state.control_root.join("encrypted-edits").join(&workspace).join(format!("{}.json",original.id));
    let other_path=pending.with_file_name(format!("{}.json",other.id));
    let unsent_path=pending.with_file_name(format!("{}.json",unsent.id));
    let protected=[fs::read(&other_path).unwrap(),fs::read(&unsent_path).unwrap()];
    let mut permissions=fs::metadata(&pending).unwrap().permissions(); permissions.set_readonly(true); fs::set_permissions(&pending,permissions).unwrap();
    login("current-manager","director");
    assert!(storage_edits::clean_customer_copies(&state,&original.database,&expected,&request,&target_hash,&authority,plan).is_err());
    let mut permissions=fs::metadata(&pending).unwrap().permissions(); permissions.set_readonly(false); fs::set_permissions(&pending,permissions).unwrap();
    let report=storage_edits::clean_customer_copies(&state,&original.database,&expected,&request,&target_hash,&authority,plan).unwrap();
    assert_eq!(report["items"].as_array().unwrap().iter().filter(|i| i["cleanupState"]=="applied").count(),3);
    assert_eq!(report["items"].as_array().unwrap().iter().filter(|i| i["cleanupState"]=="pending").count(),1);
    assert_eq!(report["allCopiesCleaned"],false);
    assert_eq!(protected,[fs::read(&other_path).unwrap(),fs::read(&unsent_path).unwrap()]);
    assert_eq!(report,storage_edits::clean_customer_copies(&state,&original.database,&expected,&request,&target_hash,&authority,plan).unwrap());
    login("original-worker","therapist");
    let list=storage_edits::list(&state,&original.database).unwrap();
    let cleaned=list["items"].as_array().unwrap().iter().find(|item| item["edit"]["id"]==original.id).unwrap();
    assert_eq!(cleaned["receipt"]["digest"],first["digest"]);
    assert_eq!(cleaned["edit"]["actorId"],"original-worker");
    assert_eq!(cleaned["edit"]["payload"]["args"][2]["performedCareItems"][0]["listPriceSnapshot"],50000);
    assert_eq!(cleaned["edit"]["payload"]["args"][2]["other"],"UNSENT-OTHER-FIELD");
    assert_eq!(cleaned["edit"]["payload"]["args"][2]["specialNote"],Value::Null);
    assert!(storage_edits::stage(&state,original.clone()).is_err());
    assert!(storage_edits::acknowledge(&state,first.clone(),json!({"id":original.id,"digest":first["digest"],"workspaceId":first["workspaceId"],
        "database":original.database,"durability":"strict"})).is_err());
    assert!(storage_edits::retain_unapplied(&state,first,true).is_err());
    storage_edits::invalidate();
}

use super::*;

fn permitted_path(kind: &str, path: &[Value]) -> bool {
    if path.len() < 4 || path[0] != "payload" || path[1] != "args" { return false; }
    let position = if kind == "chart" { 1 } else if matches!(kind, "care" | "care-complete") { 2 } else { 0 };
    if path[2].as_u64() != Some(position) { return false; }
    let field = path[3].as_str().unwrap_or("");
    if path.len() == 6 && matches!(kind, "care" | "care-complete") && field == "voiceSummaryRefs" {
        return path[4].as_u64().is_some_and(|index| index < 2000) && path[5] == "text";
    }
    if path.len() == 7 && kind == "intake" && field == "consultationSnapshot" {
        return path[4] == "questions" && path[5].as_u64().is_some_and(|index| index < 2000)
            && matches!(path[6].as_str(), Some("answer" | "answerLabels"));
    }
    if path.len() == 5 {
        return (kind == "chart" && field == "document" && matches!(path[4].as_str(), Some("blocks" | "originals")))
            || (kind == "customer-regions" && field == "changes" && matches!(path[4].as_str(), Some("residenceRegion" | "workRegion")))
            || (kind == "return-cycle" && field == "priorityCare" && matches!(path[4].as_str(), Some("goalIds" | "bodyAreaIds")));
    }
    if path.len() != 4 { return false; }
    match kind {
        "chart" => matches!(field, "assessment" | "records" | "customFields" | "memo" | "annotationsByView"),
        "care" | "care-complete" => matches!(field, "specialNote" | "beforeNote" | "responseLevel" | "responseTags"
            | "responseNote" | "nextVisitNote" | "beforeAfterNote" | "assessmentType"),
        "intake" => matches!(field, "name" | "birth" | "phone" | "job" | "referral" | "concerns" | "goals" | "allergy" | "pressure" | "heat" | "aroma" | "preferredCare"
            | "dislikedCare" | "sectionNotes" | "specialNote" | "customAnswers" | "consultationSnapshot"),
        "shared-note" | "voice-summary" => field == "text",
        "return-cycle" | "return-checkin" => matches!(field, "priorityCare" | "precautions" | "recommendation"
            | "overrideReasonCode" | "overrideReasonNote"),
        "benefit-register" | "benefit-adjust" | "benefit-use" | "benefit-reverse" | "benefit-correct" => field == "reasonNote",
        "sale-proposal" => field == "decisionReason",
        "sale-record" | "sale-reverse" | "sale-correct" => matches!(field, "note" | "reasonNote"),
        _ => false,
    }
}

fn sales_kind(edit: &Edit) -> bool { matches!(edit.kind.as_str(), "sale-proposal" | "sale-record" | "sale-reverse" | "sale-correct") }

pub(super) fn checked_manifest_scope(edit: &Edit, plan: &Value, request: &Value, target_hash: &str) -> StorageResult<()> {
    if !sales_kind(edit) { return Ok(()); }
    let error = "STORAGE_CUSTOMER_CLEANUP_RECEIPT_INVALID";
    let selections = plan["selections"].as_array().filter(|items| !items.is_empty()).ok_or(error)?;
    if plan["evidenceSource"] != "pc-request-manifest" || selections.iter().any(|selection|
        selection["requestId"] != request["requestId"] || selection["cleanupTargetHash"] != target_hash
        || selection["customerId"] != request["customerId"] || selection["revision"] != 1
        || !selection["requestHash"].as_str().is_some_and(|value| value.starts_with("sha256:") && value.len() == 50)
        || !selection["targetHash"].as_str().is_some_and(|value| value.starts_with("sha256:") && value.len() == 50)) {
        return Err(error.into());
    }
    Ok(())
}

fn record_field(kind: &str, path: &[Value], saved: bool) -> bool {
    let suffix = if saved && kind == "chart" && path.first().is_some_and(|field| field == "payload") { &path[1..] } else { path };
    if saved && kind == "chart" && suffix == path && path != [json!("assessment")] { return false; }
    let mut input = vec![json!("payload"),json!("args"),json!(if kind == "chart" {1} else {2})]; input.extend_from_slice(suffix);
    permitted_path(kind, &input)
}
fn permitted_draft_path(edit: &Edit, path: &[Value]) -> bool {
    if path.len() < 5 || path[..3] != [json!("payload"),json!("args"),json!(1)] { return false; }
    if edit.kind == "edit-draft" {
        let kind = match edit.payload["args"][0]["recordKind"].as_str() { Some("chartSession") => "chart", Some("careRecord") => "care", _ => return false };
        return (path[3] == "draft" && record_field(kind, &path[4..], false))
            || (path[3] == "baseRecord" && record_field(kind, &path[4..], true));
    }
    if path.len() < 7 || path[3] != "records" || !path[4].as_u64().is_some_and(|index| index < 2000) { return false; }
    if path[5] == "saved" { return record_field("chart", &path[6..], true); }
    if path[5] != "draft" { return false; }
    if path.len() == 8 && matches!(path[6].as_str(), Some("content" | "baseline")) {
        return matches!(path[7].as_str(), Some("blocks" | "drawings"));
    }
    path.len() == 9 && matches!(path[6].as_str(), Some("undo" | "redo"))
        && path[7].as_u64().is_some_and(|index| index < 2000) && matches!(path[8].as_str(), Some("blocks" | "drawings"))
}

// A trusted bridge may authorize removing selected content, but it cannot
// modify any other argument, original identity, attribution, amount or count.
pub(super) fn checked_projection(edit: &Edit, plan: &Value) -> StorageResult<Edit> {
    let error = "STORAGE_CUSTOMER_CLEANUP_RECEIPT_INVALID";
    let projected: Edit = serde_json::from_value(plan["projection"].clone()).map_err(|_| error)?;
    check_shape(&projected)?;
    if !plan["selections"].as_array().is_some_and(|items| !items.is_empty() && items.len() <= 2000) { return Err(error.into()); }
    if sales_kind(edit) && plan["evidenceSource"] != "pc-request-manifest" { return Err(error.into()); }
    let mut permitted = serde_json::to_value(edit).map_err(|_| error)?;
    if edit.kind == "bundle-exchange" {
        if !permitted["payload"]["args"][0]["reason"].is_string() { return Err(error.into()); }
        permitted["payload"]["args"][0]["reason"] = Value::Null;
    } else {
        let changes = plan["changes"].as_array().filter(|items| (!items.is_empty() || plan["alreadyCleaned"] == true) && items.len() <= 128).ok_or(error)?;
        let mut paths = std::collections::HashSet::new();
        for change in changes {
            let path = change["path"].as_array().ok_or(error)?;
            let allowed = if matches!(edit.kind.as_str(), "chart-draft" | "edit-draft") { permitted_draft_path(edit, path) }
                else { permitted_path(&edit.kind, path) };
            if !allowed || !paths.insert(serde_json::to_string(path).map_err(|_| error)?) {
                return Err(error.into());
            }
            // General profile input is removable only as an explicitly selected
            // field of the PC-confirmed intake, never from a customer name match.
            if edit.kind == "intake" {
                let general_field = if path.len() == 7 {
                    let field = edit.payload["args"][0]["consultationSnapshot"]["questions"]
                        [path[5].as_u64().ok_or(error)? as usize]["field"].as_str().ok_or(error)?;
                    if !matches!(field, "name" | "birth" | "phone" | "job" | "referral") { return Err(error.into()); }
                    Some(field)
                } else { path[3].as_str().filter(|field| matches!(*field, "name" | "birth" | "phone" | "job" | "referral")) };
                if let Some(field) = general_field {
                    let target_field = format!("form.{field}");
                    if !plan["selections"].as_array().unwrap().iter().any(|selection|
                        selection["storeName"] == "intakes" && selection["field"] == target_field) {
                        return Err(error.into());
                    }
                }
            }
            if edit.kind == "customer-regions" && !plan["selections"].as_array().unwrap().iter().any(|selection|
                selection["storeName"] == "customers" && selection["recordId"] == edit.payload["args"][0]["customerId"]
                && selection["field"] == path[4]) { return Err(error.into()); }
            if sales_kind(edit) && !plan["selections"].as_array().unwrap().iter().any(|selection|
                selection["field"] == path[3] && selection["targetHash"] == change["targetHash"]
                && selection["storeName"] == if edit.kind == "sale-proposal" { "salesProposals" } else { "salesLedgerEntries" }) {
                return Err(error.into());
            }
            let mut value = &mut permitted;
            for part in path {
                value = if let Some(index) = part.as_u64() { value.get_mut(index as usize) }
                    else if let Some(key) = part.as_str() { value.get_mut(key) } else { None }.ok_or(error)?;
            }
            if value.is_null() { return Err(error.into()); }
            *value = Value::Null;
        }
    }
    if serde_json::to_value(&projected).map_err(|_| error)? != permitted { return Err(error.into()); }
    Ok(projected)
}

#[cfg(test)] mod tests {
    use super::*;
    #[test] fn customer_regions_cleanup_preserves_other_region_and_identity() {
        let edit: Edit = serde_json::from_value(json!({"id":"81111111-1111-4111-8111-111111111111","kind":"customer-regions",
            "database":"body-conditioner-test","actorId":"original","storeId":"shop","windowId":"main","createdAt":"2026-10-12T00:00:00Z",
            "payload":{"deviceId":"pc","args":[{"customerId":"customer","storeId":"shop","expectedRevision":4,
                "changes":{"residenceRegion":"3171025900","workRegion":"3171025900"}}]}})).unwrap();
        let mut projected = serde_json::to_value(&edit).unwrap();
        projected["payload"]["args"][0]["changes"]["residenceRegion"] = Value::Null;
        let plan = json!({"projection":projected,"selections":[{"storeName":"customers","recordId":"customer","field":"residenceRegion"}],
            "changes":[{"path":["payload","args",0,"changes","residenceRegion"]}]});
        assert!(checked_projection(&edit, &plan).is_ok());
        for field in ["recordId","field","storeName"] {
            let mut bad=plan.clone(); bad["selections"][0][field]=json!("different");
            assert!(checked_projection(&edit, &bad).is_err());
        }
        let mut bad=plan.clone(); bad["projection"]["payload"]["args"][0]["expectedRevision"]=json!(5);
        assert!(checked_projection(&edit, &bad).is_err());
        let mut bad=plan.clone(); bad["projection"]["payload"]["args"][0]["changes"]["workRegion"]=Value::Null;
        assert!(checked_projection(&edit, &bad).is_err());
    }
    #[test] fn customer_cleanup_general_information_requires_exact_intake_selection() {
        let edit: Edit = serde_json::from_value(json!({"id":"81111111-1111-4111-8111-111111111111","kind":"intake",
            "database":"body-conditioner-test","actorId":"original","storeId":"shop","windowId":"main","createdAt":"2026-10-07T00:00:00Z",
            "payload":{"customerId":"customer","deviceId":"pc","businessEntitlementProof":{"preserved":true},
                "args":[{"name":"SYNTHETIC","birth":"1990-01-02","phone":"010-1234-5678","job":"office","referral":"friend",
                    "consultationSnapshot":{"questions":[{"id":"job-q","field":"job","answer":"office","answerLabels":["office label"]},
                        {"id":"referral-q","field":"referral","answer":"friend","answerLabels":["friend label"]},
                        {"id":"health-q","field":"allergy","answer":"KEEP_HEALTH","answerLabels":["KEEP_HEALTH_LABEL"]}]},
                    "concerns":["KEEP_HEALTH"],"gender":"KEEP_GENDER","appointmentId":"KEEP_RESERVATION"}]}})).unwrap();
        let fields = ["name","birth","phone","job","referral"];
        let mut projected = serde_json::to_value(&edit).unwrap();
        for field in fields { projected["payload"]["args"][0][field] = Value::Null; }
        let mut plan = json!({"projection":projected,
            "selections":fields.iter().map(|field|json!({"storeName":"intakes","recordId":"intake","field":format!("form.{field}")})).collect::<Vec<_>>(),
            "changes":fields.iter().map(|field|json!({"path":["payload","args",0,field]})).collect::<Vec<_>>()});
        for index in [0,1] { for field in ["answer","answerLabels"] {
            plan["projection"]["payload"]["args"][0]["consultationSnapshot"]["questions"][index][field] = Value::Null;
            plan["changes"].as_array_mut().unwrap().push(json!({"path":["payload","args",0,"consultationSnapshot","questions",index,field]}));
        }}
        assert!(checked_projection(&edit, &plan).is_ok());
        let mut bad=plan.clone(); bad["selections"][0]["field"]=json!("form.phone");
        assert!(checked_projection(&edit, &bad).is_err());
        let mut bad=plan.clone(); bad["selections"][0]["storeName"]=json!("customers");
        assert!(checked_projection(&edit, &bad).is_err());
        for field in ["gender","appointmentId"] {
            let mut bad=plan.clone(); bad["projection"]["payload"]["args"][0][field]=Value::Null;
            bad["changes"].as_array_mut().unwrap().push(json!({"path":["payload","args",0,field]}));
            assert!(checked_projection(&edit, &bad).is_err());
        }
        let mut bad=plan.clone(); bad["projection"]["payload"]["args"][0]["concerns"]=Value::Null;
        assert!(checked_projection(&edit, &bad).is_err());
        let mut bad=plan.clone(); bad["selections"][3]["field"]=json!("form.phone");
        assert!(checked_projection(&edit, &bad).is_err());
        for field in ["answer","answerLabels","id","field"] {
            let mut bad=plan.clone(); bad["projection"]["payload"]["args"][0]["consultationSnapshot"]["questions"][2][field]=Value::Null;
            bad["changes"].as_array_mut().unwrap().push(json!({"path":["payload","args",0,"consultationSnapshot","questions",2,field]}));
            assert!(checked_projection(&edit, &bad).is_err());
        }
        let mut basic=edit.clone(); basic.kind="customer-basic".into();
        let mut basic_plan=plan.clone(); basic_plan["projection"]["kind"]=json!("customer-basic");
        assert!(checked_projection(&basic, &basic_plan).is_err());
    }
    #[test] fn customer_cleanup_remaining_draft_paths_keep_identity_and_financial_fields() {
        let edit: Edit = serde_json::from_value(json!({"id":"91111111-1111-4111-8111-111111111111","kind":"chart-draft",
            "database":"body-conditioner-test","actorId":"original","storeId":"shop","windowId":"main","createdAt":"2026-10-06T00:00:00Z",
            "payload":{"deviceId":"pc","args":[{"customerId":"customer","scope":"drafts"},{"version":1,"records":[{
                "id":"chart","saved":{"payload":{"document":{"blocks":[{"text":"KNOWN"}]},"selectedPrograms":[{"price":50000}]}},
                "draft":{"baseline":{"blocks":[{"text":"KNOWN"}],"drawings":{}},"content":{"blocks":[{"text":"UNSENT"}]}}}]}]}})).unwrap();
        let paths=vec![json!(["payload","args",1,"records",0,"saved","payload","document","blocks"]),
            json!(["payload","args",1,"records",0,"draft","baseline","blocks"])];
        let mut projected=serde_json::to_value(&edit).unwrap();
        projected["payload"]["args"][1]["records"][0]["saved"]["payload"]["document"]["blocks"]=Value::Null;
        projected["payload"]["args"][1]["records"][0]["draft"]["baseline"]["blocks"]=Value::Null;
        let plan=json!({"projection":projected,"selections":[{"recordId":"chart"}],"changes":paths.iter().map(|path|json!({"path":path})).collect::<Vec<_>>()});
        assert!(checked_projection(&edit,&plan).is_ok());
        let mut bad=plan.clone(); bad["projection"]["payload"]["args"][1]["records"][0]["saved"]["payload"]["selectedPrograms"]=Value::Null;
        bad["changes"].as_array_mut().unwrap().push(json!({"path":["payload","args",1,"records",0,"saved","payload","selectedPrograms"]}));
        assert!(checked_projection(&edit,&bad).is_err());
        let mut bad=plan.clone(); bad["projection"]["actorId"]=json!("other"); assert!(checked_projection(&edit,&bad).is_err());
        let mut bad=plan.clone(); bad["projection"]["payload"]["args"][1]["records"][0]["draft"]["content"]["blocks"]=Value::Null;
        assert!(checked_projection(&edit,&bad).is_err());
    }
    #[test] fn customer_cleanup_projection_preserves_other_input_and_rejects_extra_changes() {
        let edit: Edit = serde_json::from_value(json!({"id":"11111111-1111-4111-8111-111111111111", "kind":"care",
            "database":"body-conditioner-test", "actorId":"original", "storeId":"shop", "windowId":"main",
            "createdAt":"2026-10-06T00:00:00Z", "payload":{"args":["customer","visit",{"specialNote":"synthetic",
                "performedCareItems":[{"quantity":3,"listPriceSnapshot":45000}],"unreceived":"preserved",
                "voiceSummaryRefs":[{"summaryId":"summary","segmentId":"segment","actorId":"original","text":"synthetic-summary"}]}],"deviceId":"pc"}})).unwrap();
        let mut projected = serde_json::to_value(&edit).unwrap(); projected["payload"]["args"][2]["specialNote"] = Value::Null;
        projected["payload"]["args"][2]["voiceSummaryRefs"][0]["text"] = Value::Null;
        let plan = json!({"projection":projected,"selections":[{"recordId":"CARE-visit"}],
            "changes":[{"path":["payload","args",2,"specialNote"]},{"path":["payload","args",2,"voiceSummaryRefs",0,"text"]}]});
        assert!(checked_projection(&edit,&plan).is_ok());
        for path in [vec!["actorId"], vec!["payload","deviceId"]] {
            let mut bad=plan.clone(); let mut value=&mut bad["projection"];
            for key in path { value=value.get_mut(key).unwrap(); } *value=json!("changed");
            assert!(checked_projection(&edit,&bad).is_err());
        }
        let mut bad=plan.clone(); bad["projection"]["payload"]["args"][2]["performedCareItems"]=Value::Null;
        bad["changes"].as_array_mut().unwrap().push(json!({"path":["payload","args",2,"performedCareItems"]}));
        assert!(checked_projection(&edit,&bad).is_err());
        let mut bad=plan.clone(); bad["changes"][0]["path"]=json!(["payload","args",2,"unreceived"]);
        assert!(checked_projection(&edit,&bad).is_err());
        let mut bad=plan.clone(); bad["projection"]["payload"]["args"][2]["voiceSummaryRefs"][0]["summaryId"]=json!("other-summary");
        assert!(checked_projection(&edit,&bad).is_err());
    }
}

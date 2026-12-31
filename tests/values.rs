use skimra::{api, compile, format, lsp, report, rights, typescript};

fn codes(source: &str) -> Vec<&'static str> {
    match compile(source) {
        Ok(_) => vec![],
        Err(diags) => diags.into_iter().map(|d| d.code).collect(),
    }
}

#[test]
fn decimal_choices_text_and_aggregates_compile() {
    let source = r#"app Market
roles Seller, Buyer

data Stall {
  title: public Text
  days: public Choices("Mon", "Tue", "Wed")
  fee: public Decimal(2)
  changed by Seller
  check length(title) >= 2 "Use at least two characters."
  check fee >= 0.00 "Fee cannot be negative."
}

data Bid {
  stall: public Stall
  bidder: Text
  amount: Decimal(2)
  day: public Date
  seen by Buyer, Seller
  changed by Seller
  keep 90 days
}

purpose Sales {
  reason "Follow bids on market stalls and contact bidders"
  uses Bid.bidder, Bid.amount
  who Seller
}

fn per_day(total: Decimal(2), count: Int) -> Decimal(2) {
  return total / count else 0.00
}

fn whole_kr(price: personal Decimal(2)) -> personal Int {
  return round(price, 0)
}

screen Overview for Sales {
  heading "Market"
  form Stall "Add stall"
  form Bid "Place bid"
  text "Total bids: {sum(Bid.amount)}"
  text "Low: {least(Bid.amount) else 0.00} High: {most(Bid.amount) else 0.00} Avg: {average(Bid.amount) else 0.00}"
  text "First day: {least(Bid.day) else none} Last day: {most(Bid.day) else none}"
  list Stall as s where days has "Mon" and lower(title) has "tea" by fee down {
    text "{title} ({days}, {length(days)} days) — {fee}, per 2: {per_day(fee * 2, 2)}, rounded: {round(fee, 1)}"
    button "Edit" asks fee, days
    list Bid where stall == s {
      text "{bidder}: {amount} (whole {whole_kr(amount)})"
    }
  }
  export Stall by fee { title, days, fee }
}

screen Public who Buyer {
  list Stall where fee <= 100.00 {
    text "{title}: {fee} ({days})"
  }
}

api Feed for Sales {
  high: most(Bid.amount) else 0.00
  stalls: list Stall {
    title
    days
    fee
    edit: button asks fee, days
  }
  add: form Stall
}
"#;
    let program = compile(source).expect("valid program");
    let schema = api::schema(&program);
    let json = schema.json();
    assert!(json.contains(r#""type":"Decimal","decimals":2"#));
    assert!(json.contains(r#""type":"Choices","choices":["Mon","Tue","Wed"]"#));
    let ts = typescript::module(&schema);
    assert!(ts.contains("high: string;"));
    assert!(ts.contains(r#"days: ("Mon" | "Tue" | "Wed")[];"#));
    assert!(ts.contains("fee: string;"));
    let formatted = format::format(source).expect("formats cleanly");
    assert_eq!(formatted, format::format(&formatted).expect("idempotent"));
}

#[test]
fn invalid_decimal_choices_round_and_aggregates_are_stopped() {
    // E200: Decimal without scale or out of range
    assert_eq!(
        codes("app A\ndata D { x: public Decimal }\nscreen S { list D { text x } }"),
        vec!["E200"]
    );
    assert_eq!(
        codes("app A\ndata D { x: public Decimal(0) }\nscreen S { list D { text x } }"),
        vec!["E200"]
    );
    assert_eq!(
        codes("app A\ndata D { x: public Decimal(7) }\nscreen S { list D { text x } }"),
        vec!["E200"]
    );
    // E201: Decimal literal with > 6 decimals
    assert_eq!(codes("app A\nscreen S { text 1.1234567 }"), vec!["E201"]);
    // E003: Decimal literal overflow
    assert_eq!(
        codes("app A\nscreen S { text 90071992547410.00 }"),
        vec!["E003"]
    );
    // E202: round bad arg count or non-literal / out-of-range precision
    assert!(
        codes("app A\ndata D { x: public Decimal(2) }\nscreen S { list D { text round(x) } }")
            .contains(&"E202")
    );
    assert!(
        codes("app A\ndata D { x: public Decimal(2) }\nscreen S { list D { text round(x, 7) } }")
            .contains(&"E202")
    );
    assert!(
        codes("app A\ndata D { x: public Decimal(2) n: public Int }\nscreen S { list D { text round(x, n) } }")
            .contains(&"E202")
    );
    // E203: Choices cannot have steps
    assert!(
        codes(
            r#"app A
data D {
  days: public Choices("Mon", "Tue") steps { "Mon" to "Tue" }
}
screen S { list D { text days } }"#
        )
        .contains(&"E203")
    );
    // E204: Cannot sort by Choices
    assert!(
        codes(
            r#"app A
data D { days: public Choices("Mon", "Tue") }
screen S { list D by days { text days } }"#
        )
        .contains(&"E204")
    );
    // E205: Wrong arg count for length / lower
    assert!(codes("app A\nscreen S { text length() }").contains(&"E205"));
    assert!(codes("app A\nscreen S { text lower(\"a\", \"b\") }").contains(&"E205"));
    // E206: least/most/average without else
    assert_eq!(
        codes("app A\ndata D { n: public Int }\nscreen S { text least(D.n) }"),
        vec!["E206"]
    );
    assert_eq!(
        codes("app A\ndata D { n: public Int }\nscreen S { text most(D.n) }"),
        vec!["E206"]
    );
    assert_eq!(
        codes("app A\ndata D { n: public Int }\nscreen S { text average(D.n) }"),
        vec!["E206"]
    );
    // E012: Cannot name function least/most/average
    for name in ["least", "most", "average"] {
        assert_eq!(
            codes(&format!(
                "app A\nfn {name}(x: Int) -> Int {{ return x }}\nscreen S {{ text 1 }}"
            )),
            vec!["E012"]
        );
    }
    // E050: mismatched Decimal scales, Decimal * Decimal, Decimal / Decimal, has on Int
    assert!(
        codes("app A\ndata D { a: public Decimal(2) b: public Decimal(3) }\nscreen S { list D { text a + b } }")
            .contains(&"E050")
    );
    assert!(
        codes("app A\ndata D { a: public Decimal(2) b: public Decimal(2) }\nscreen S { list D { text a * b } }")
            .contains(&"E050")
    );
    assert!(
        codes("app A\ndata D { a: public Decimal(2) b: public Decimal(2) }\nscreen S { list D { text a / b else 0.00 } }")
            .contains(&"E050")
    );
    assert!(
        codes("app A\ndata D { n: public Int }\nscreen S { list D where n has \"1\" { text n } }")
            .contains(&"E050")
    );
    // E065: Decimal / var without else
    assert!(
        codes("app A\ndata D { a: public Decimal(2) n: public Int }\nscreen S { list D { text a / n } }")
            .contains(&"E065")
    );
    // E063: typo in Choices has
    assert!(
        codes(
            r#"app A
data D { days: public Choices("Mon", "Tue") }
screen S { list D where days has "Sun" { text days } }"#
        )
        .contains(&"E063")
    );
    // E064: optional Decimal or optional Choices
    assert!(
        codes("app A\ndata D { p: public optional Decimal(2) }\nscreen S { list D { text p } }")
            .contains(&"E064")
    );
    assert!(
        codes(
            r#"app A
data D { d: public optional Choices("Mon", "Tue") }
screen S { list D { text d } }"#
        )
        .contains(&"E064")
    );
    // E142: places for each Choices
    assert!(
        codes(
            r#"app A
data D {
  days: public Choices("Mon", "Tue")
  places 2 for each days
}
screen S { list D { text placed } }"#
        )
        .contains(&"E142")
    );
}

#[test]
fn aggregates_and_new_operations_keep_protection_and_ownership() {
    // P006: reading a protected field inside least/most/average without purpose
    assert!(
        codes(
            r#"app A
data Bid { amount: Decimal(2) keep 90 days }
purpose P { reason "Collect bids from people" uses Bid.amount }
screen In for P { form Bid }
screen Out { text most(Bid.amount) else 0.00 }"#
        )
        .contains(&"P006")
    );
    // P001: logging average of protected field without mask / to log
    assert!(
        codes(
            r#"app A
data Bid { amount: Decimal(2) keep 90 days }
purpose P { reason "Collect bids from people" uses Bid.amount }
screen S for P {
  form Bid
  button "Log" { log(average(Bid.amount) else 0.00) }
}"#
        )
        .contains(&"P001")
    );
    // P002: storing protected least/most/average into open field
    assert!(
        codes(
            r#"app A
data Bid { amount: Decimal(2) keep 90 days }
data Summary { best: Decimal(2) = 0.00 }
purpose P { reason "Collect bids from people" uses Bid.amount }
screen S for P {
  form Bid
  list Summary {
    text best
    button "Copy" { best = most(Bid.amount) else 0.00 }
  }
}"#
        )
        .contains(&"P002")
    );
    // P005: passing protected Decimal/Text to open fn parameter via round/lower/length
    assert!(
        codes(
            r#"app A
data Item { name: Text price: Decimal(2) keep 90 days }
purpose P { reason "Keep item prices and names" uses Item.name, Item.price }
fn show_len(n: Int) -> Int { return n }
screen S for P {
  form Item
  list Item { text show_len(length(lower(name))) text round(price, 0) }
}"#
        )
        .contains(&"P005")
    );
    // P015: ownership prevents reading another person's field in least/most/average
    assert!(
        codes(
            r#"app A
roles Member, Board
data Bid {
  title: public Text
  amount: Decimal(2)
  owner: Person = me
  seen by owner, Board
  changed by owner
  keep 90 days
}
purpose P { reason "Let members see their bids" uses Bid.amount, Bid.owner who Member, Board }
screen S for P {
  form Bid
  text most(Bid.amount) else 0.00
}"#
        )
        .contains(&"P015")
    );
    // P018: writing aggregate of owned records to shared record
    assert!(
        codes(
            r#"app A
roles Member, Board
data Bid {
  amount: Decimal(2)
  owner: Person = me
  seen by owner, Board
  changed by owner
  keep 90 days
}
data BoardNote {
  top: Decimal(2) = 0.00
  seen by Member, Board
  changed by Member, Board
}
purpose P { reason "Let members track bids" uses Bid.amount, Bid.owner, BoardNote.top who Member, Board }
screen S for P {
  form Bid
  list BoardNote {
    text top
    button "Update" { top = least(Bid.amount where owner == me) else 0.00 }
  }
}"#
        )
        .contains(&"P018")
    );
    // P007: thinned data makes least/most/average protected
    assert!(
        codes(
            r#"app A
data Bid { note: Text amount: public Decimal(2) keep 90 days }
purpose P { reason "Review notes on bids" uses Bid.note }
screen Work for P {
  form Bid
  list Bid { text note text amount }
  button "Clear" { remove Bid where lower(note) has "spam" }
}
screen Open { text average(Bid.amount) else 0.00 }"#
        )
        .contains(&"P007")
    );
    // Protected or owned values in `else` of least/most/average must be stopped everywhere:
    // 1. On a screen (P006 without purpose, P015 without ownership proof)
    assert!(
        codes(
            r#"app A
data Bid { amount: public Decimal(2) }
data Secret { floor: Decimal(2) keep 90 days }
purpose P { reason "Keep secret floor values" uses Secret.floor }
screen In for P { form Bid form Secret }
screen Out { list Secret { text most(Bid.amount) else floor } }"#
        )
        .contains(&"P006")
    );
    assert!(
        codes(
            r#"app A
roles Member, Board
data Bid { amount: public Decimal(2) }
data Secret {
  title: public Text
  floor: Decimal(2)
  owner: Person = me
  seen by owner, Board
  changed by owner
  keep 90 days
}
purpose P { reason "View own secret floors" uses Secret.floor, Secret.owner who Member, Board }
screen S for P {
  form Bid
  form Secret
  list Secret { text title text most(Bid.amount) else floor }
}"#
        )
        .contains(&"P015")
    );
    // 2. In a condition guarding a button (P003 for open write, P018 for shared write)
    assert!(
        codes(
            r#"app A
data Bid { amount: public Decimal(2) }
data Secret { floor: Decimal(2) flag: Bool = false keep 90 days }
purpose P { reason "Review secret floors" uses Secret.floor }
screen S for P {
  form Bid
  form Secret
  list Secret {
    text floor
    if most(Bid.amount) else floor > 10.00 {
      button "Flag" { flag = true }
    }
  }
}"#
        )
        .contains(&"P003")
    );
    assert!(
        codes(
            r#"app A
roles Member, Board
data Bid { amount: public Decimal(2) }
data Secret {
  floor: Decimal(2)
  owner: Person = me
  seen by owner, Board
  changed by owner
  keep 90 days
}
data Shared {
  noted: Bool = false
  seen by Member, Board
  changed by Member, Board
}
purpose P { reason "Review secret floors" uses Secret.floor, Secret.owner who Member, Board }
screen S for P {
  form Bid
  form Secret
  list Secret where owner == me {
    if most(Bid.amount) else floor > 10.00 {
      button "Mark" { change Shared { noted = true } }
    }
  }
  list Shared { text noted }
}"#
        )
        .contains(&"P018")
    );
    // 3. Inside a button writing to another record (P002, P007, P018)
    assert!(
        codes(
            r#"app A
data Bid { amount: public Decimal(2) }
data Secret { floor: Decimal(2) copy: Decimal(2) = 0.00 keep 90 days }
purpose P { reason "Review secret floors" uses Secret.floor }
screen S for P {
  form Bid
  form Secret
  list Secret {
    text copy
    button "Copy" { copy = least(Bid.amount) else floor }
  }
}"#
        )
        .contains(&"P002")
    );
    assert!(
        codes(
            r#"app A
roles Member, Board
data Bid { amount: public Decimal(2) }
data Secret {
  floor: Decimal(2)
  owner: Person = me
  seen by owner, Board
  changed by owner
  keep 90 days
}
data Shared {
  val: personal Decimal(2) = 0.00
  seen by Member, Board
  changed by Member, Board
  keep 90 days
}
purpose P { reason "Review secret floors" uses Secret.floor, Secret.owner, Shared.val who Member, Board }
screen S for P {
  form Bid
  form Secret
  list Secret as s where owner == me {
    text floor
    button "Share" { change Shared { val = average(Bid.amount) else s.floor } }
  }
  list Shared { text val }
}"#
        )
        .contains(&"P018")
    );
}

#[test]
fn rights_and_report_tell_about_least_most_and_average_in_en_and_sv() {
    for (lang, expect_least, expect_most, expect_avg) in [
        (
            "en",
            "Can see the smallest \"Amount\".",
            "Can see the largest \"Amount\".",
            "Can see the average of \"Amount\".",
        ),
        (
            "sv",
            "Kan se minsta \"Amount\".",
            "Kan se största \"Amount\".",
            "Kan se medelvärdet av \"Amount\".",
        ),
    ] {
        let old = format!(
            r#"app Bids
language "{lang}"
roles Staff
data Bid {{ amount: public Decimal(2) }}
screen S who Staff {{ form Bid list Bid {{ text amount }} }}"#
        );
        let new = format!(
            r#"app Bids
language "{lang}"
roles Staff
data Bid {{ amount: public Decimal(2) }}
screen S who Staff {{
  form Bid
  text least(Bid.amount) else 0.00
  text most(Bid.amount) else 0.00
  text average(Bid.amount) else 0.00
  list Bid {{ text amount }}
}}"#
        );
        let p_old = compile(&old).unwrap();
        let p_new = compile(&new).unwrap();
        let f_old = rights::facts(&p_old).unwrap();
        let f_new = rights::facts(&p_new).unwrap();
        let (diff, notes) = report::review(&p_old, &p_new, &f_old, &f_new);
        let text = report::compared(&p_old, &p_new, &diff, &notes);
        assert!(
            text.contains(if lang == "sv" { "MER" } else { "MORE" }),
            "{text}"
        );
        assert!(text.contains(expect_least), "{text}");
        assert!(text.contains(expect_most), "{text}");
        assert!(text.contains(expect_avg), "{text}");
    }
}

#[test]
fn lsp_hover_shows_decimal_and_choices_types() {
    let source = "app Shop\ndata Item {\n  price: public Decimal(2)\n  tags: public Choices(\"Hot\", \"Cold\")\n}\nscreen S { list Item { text price text tags } }\n";
    let mut input = Vec::new();
    let push = |buf: &mut Vec<u8>, body: &str| {
        let header = format!("Content-Length: {}\r\n\r\n{body}", body.len());
        buf.extend_from_slice(header.as_bytes());
    };
    push(
        &mut input,
        r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}"#,
    );
    push(
        &mut input,
        &format!(
            r#"{{"jsonrpc":"2.0","method":"textDocument/didOpen","params":{{"textDocument":{{"uri":"file:///a.skim","text":{}}}}}}}"#,
            skimra::diag::quote(source)
        ),
    );
    // Hover over `price` on line 2 col 2 and `tags` on line 3 col 2
    push(
        &mut input,
        r#"{"jsonrpc":"2.0","id":2,"method":"textDocument/hover","params":{"textDocument":{"uri":"file:///a.skim"},"position":{"line":2,"character":3}}}"#,
    );
    push(
        &mut input,
        r#"{"jsonrpc":"2.0","id":3,"method":"textDocument/hover","params":{"textDocument":{"uri":"file:///a.skim"},"position":{"line":3,"character":3}}}"#,
    );
    push(
        &mut input,
        r#"{"jsonrpc":"2.0","id":4,"method":"shutdown","params":null}"#,
    );
    push(&mut input, r#"{"jsonrpc":"2.0","method":"exit"}"#);
    let mut output = Vec::new();
    assert!(lsp::serve(input.as_slice(), &mut output).unwrap());
    let text = String::from_utf8(output).unwrap();
    assert!(text.contains("Item.price: Decimal(2)"), "{text}");
    assert!(
        text.contains(r#"Item.tags: Choices(\"Hot\", \"Cold\")"#),
        "{text}"
    );
}

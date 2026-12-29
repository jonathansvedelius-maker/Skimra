import Owners
/-!
Like `Compare.lean`, for whose the records are. Each program is about reading or about changing.
`lake env lean --run CompareOwners.lean 300 1`
-/
open Skimra.Owners

abbrev Gen := StateM Nat

def pick (n : Nat) : Gen Nat := do
  let s := ((← get) * 6364136223846793005 + 1442695040888963407) % 2 ^ 64
  set s
  return s / 2 ^ 33 % n

def chance (percent : Nat) : Gen Bool := return (← pick 100) < percent

def oneOf {α} [Inhabited α] (l : List α) : Gen α := return l.getD (← pick l.length) default

instance : Inhabited Expr := ⟨.lit 0⟩
instance : Inhabited Stmt := ⟨.skip⟩
instance : Inhabited Root := ⟨.me⟩

/-! ## Four kinds of records -/

inductive Kind where
  | int | person | link (d : Data)
deriving BEq

instance : Inhabited Kind := ⟨.int⟩

def fields : Data → List Kind
  | 0 => [.int, .person]
  | 1 => [.int, .link 0, .person]
  | 2 => [.int, .link 1, .person, .link 0]
  | _ => [.int, .link 2, .person]

def letter (d : Data) : String := ["a", "b", "c", "d"].getD d "x"
def dataName (d : Data) : String := (letter d).toUpper ++ letter d
def fieldName (d : Data) (f : Nat) : String := s!"{letter d}{f}"
def link (d : Data) (f : Nat) : Option Data :=
  match (fields d)[f]? with | some (.link to) => some to | _ => none
def leads (d : Data) (f : Nat) : Bool := (fields d)[f]? != some .int

/-- Every way from a record, with what it leads to. -/
def ways : Nat → Data → List (List Nat × Kind)
  | 0, _ => []
  | n + 1, d => (List.range (fields d).length).flatMap fun f =>
    match (fields d).getD f .int with
    | .link to => ([f], .link to) :: (ways n to).map fun (p, k) => (f :: p, k)
    | k => [([f], k)]

def people (d : Data) : List (List Nat) :=
  (ways 5 d).filterMap fun (p, k) => if k == .person then some p else none

/-! ## Skimra text -/

def pathText : Data → List Nat → List String
  | _, [] => []
  | d, f :: p => fieldName d f :: pathText ((link d f).getD 0) p

/-- The innermost record has no name in a sum. -/
def termText (Δ : List Data) : Term → String
  | (.me, _) => "me"
  | (.row k, p) =>
    let way := pathText (Δ.getD k 0) p
    if k + 1 = Δ.length then if p.isEmpty then "it" else ".".intercalate way
    else ".".intercalate (s!"r{k}" :: way)

def text (Δ : List Data) : Expr → String
  | .lit v => toString v
  | .term t => termText Δ t
  | .bin k a b => s!"{text Δ a} {if k = 0 then "+" else "<"} {text Δ b}"
  | .eq a b => s!"{text Δ a} == {text Δ b}"
  | .ne a b => s!"{text Δ a} != {text Δ b}"
  | .and a b => s!"({text Δ a}) and ({text Δ b})"
  | .or a b => s!"({text Δ a}) or ({text Δ b})"
  | .not a => s!"not ({text Δ a})"
  | .fold d c v =>
    let c := text (Δ ++ [d]) c
    match v with
    | .term (_, p) => s!"sum({".".intercalate (dataName d :: pathText d p)} where {c})"
    | _ => s!"count({dataName d} where {c})"

def lines (Δ : List Data) (indent : String) : Stmt → String
  | .skip => ""
  | .seq a b => lines Δ indent a ++ lines Δ indent b
  | .ite c a b =>
    s!"{indent}if {text Δ c} \{\n" ++ lines Δ (indent ++ "  ") a ++
      s!"{indent}} else \{\n" ++ lines Δ (indent ++ "  ") b ++ s!"{indent}}\n"
  | .assign f e => s!"{indent}{fieldName (Δ.getLastD 0) f} = {text Δ e}\n"
  | .change d c b =>
    s!"{indent}change {dataName d} as r{Δ.length} where {text (Δ ++ [d]) c} \{\n" ++
      lines (Δ ++ [d]) (indent ++ "  ") b ++ s!"{indent}}\n"
  | .removeAll d c =>
    s!"{indent}remove {dataName d} as r{Δ.length} where {text (Δ ++ [d]) c}\n"
  | .remove => s!"{indent}remove\n"

/-! ## Random programs -/

def terms (Δ : List Data) (want : Kind) (inner : Bool) : List Term :=
  let rows := (List.range Δ.length).filter fun k => !inner || k + 1 = Δ.length
  let found := rows.flatMap fun k =>
    let d := Δ.getD k 0
    let whole := if want == .link d then [(Root.row k, [])] else []
    whole ++ (ways 4 d).filterMap fun (p, to) => if to == want then some (Root.row k, p) else none
  if want == .person then (Root.me, []) :: found else found

partial def condition (Δ : List Data) (depth : Nat) (sums : Bool) : Gen Expr := do
  let number : Gen Expr := do
    if sums && (← chance 25) then
      let d ← pick 4
      let c ← condition (Δ ++ [d]) 1 false
      return .fold d c (if ← chance 50 then .lit 1 else .term (.row Δ.length, [0]))
    if ← chance 30 then return .lit (← pick 4)
    return .term (← oneOf (terms Δ .int (← chance 60)))
  let me : Expr := .term (.me, [])
  match ← pick (if depth = 0 then 9 else 14) with
  -- Mostly about whose it is, or nearly every program would be stopped.
  | 0 | 1 | 2 | 3 | 4 =>
    let d := Δ.getLastD 0
    return .eq (.term (.row (Δ.length - 1), ← oneOf (people d))) me
  | 5 | 6 =>
    let want ← oneOf [Kind.person, .link 0, .link 1, .link 2, .link 3]
    let left := terms Δ want true
    if left.isEmpty then return .bin 2 (← number) (← number)
    let a := Expr.term (← oneOf left)
    let b := Expr.term (← oneOf (terms Δ want false))
    return if ← chance 85 then .eq a b else .ne a b
  | 7 | 8 =>
    if ← chance 50 then return .eq (← number) (← number) else return .bin 2 (← number) (← number)
  | 9 | 10 | 11 => return .and (← condition Δ (depth - 1) sums) (← condition Δ (depth - 1) sums)
  | 12 => return .or (← condition Δ (depth - 1) sums) (← condition Δ (depth - 1) sums)
  | _ => return .not (← condition Δ (depth - 1) sums)

partial def stmt (Δ : List Data) (depth many : Nat) : Gen Stmt := do
  let block (Δ : List Data) (many : Nat) : Gen Stmt := do
    let first ← stmt Δ (depth - 1) many
    if ← chance 25 then return .seq first (← stmt Δ (depth - 1) many) else return first
  let number := terms Δ .int false
  let assign : Stmt := .assign 0 (← if ← chance 50 then pure (Expr.lit 1) else
    pure (Expr.bin 0 (.term (← oneOf number)) (.lit 1)))
  match ← pick (if depth = 0 then 5 else 10) with
  | 0 | 1 | 2 => return assign
  | 3 => return if many = 0 then .remove else assign
  | 4 =>
    if many < 2 then
      let d ← pick 4
      return .removeAll d (← condition (Δ ++ [d]) 2 true)
    else return assign
  | 5 | 6 => return .ite (← condition Δ 1 true) (← block Δ many) (← block Δ many)
  | _ =>
    if many < 2 then
      let d ← pick 4
      return .change d (← condition (Δ ++ [d]) 2 true) (← block (Δ ++ [d]) (many + 1))
    else return assign

def roleName (r : Nat) : String := ["Member", "Board"].getD r "?"

def audienceText (d : Data) (a : Audience) : String :=
  ", ".intercalate (a.people.map (fun p => ".".intercalate (pathText d p)) ++ a.roles.map roleName)

def some_ {α} (l : List α) (percent : Nat) : Gen (List α) := do
  let mut out := []
  for x in l do if ← chance percent then out := out ++ [x]
  return out

/-- One program, and whether the check accepts it. -/
def program : Gen (String × String × Bool) := do
  let mut isOpen : List (List Bool) := []
  let mut seen : List (Option Audience) := []
  let mut changed : List (Option Audience) := []
  for d in [0, 1, 2, 3] do
    let share := if ← chance 40 then 0 else 35
    let mut marks : List Bool := []
    for _ in fields d do marks := marks ++ [← chance share]
    let mut a : Audience := ⟨← some_ [0, 1] 25, ← some_ (people d) 60⟩
    if a.roles.isEmpty && a.people.isEmpty then a := ⟨[1], []⟩
    let c : Audience := ⟨← some_ a.roles 60, ← some_ a.people 60⟩
    let nobody := marks.all id
    isOpen := isOpen ++ [marks]
    seen := seen ++ [if nobody then none else some a]
    changed := changed ++
      [if c.roles.isEmpty && c.people.isEmpty then none else some c]
  let app : App := ⟨link, fun d f => (isOpen.getD d []).getD f false,
    fun d => (isOpen.getD d []).any id, fun d => seen.getD d none, fun d => changed.getD d none⟩
  let who ← oneOf [[0], [1], [0, 1], [0, 1]]
  let roles := ", ".intercalate (who.map roleName)
  let mut out := "app Trial roles Member, Board\n"
  let mut uses : List String := []
  for d in [0, 1, 2, 3] do
    out := out ++ s!"data {dataName d} \{\n"
    for f in List.range (fields d).length do
      let type := match (fields d).getD f .int with
        | .int => "Int" | .person => "Person" | .link to => dataName to
      let mark := if app.isOpen d f then "public " else ""
      if !app.isOpen d f then uses := uses ++ [s!"{dataName d}.{fieldName d f}"]
      out := out ++ s!"  {fieldName d f}: {mark}{type}\n"
    if let some a := app.seen d then out := out ++ s!"  seen by {audienceText d a}\n"
    if let some a := app.changed d then out := out ++ s!"  changed by {audienceText d a}\n"
    out := out ++ "}\n"
  let screen ← if uses.isEmpty then pure s!"screen Desk who {roles}" else do
    out := out ++ s!"purpose Work \{ reason \"Everything is needed here\" uses {", ".intercalate uses} who {roles} }\n"
    pure "screen Desk for Work"
  let d ← pick 4
  let c ← condition [d] 2 true
  let list := s!"{screen} \{ list {dataName d} as r0 where {text [d] c} \{"
  if ← chance 50 then
    let v ← if ← chance 80 then pure (Expr.term (← oneOf (terms [d] .int true))) else do
      let e ← pick 4
      pure (Expr.fold e (← condition [d, e] 1 false) (.lit 1))
    let good := Shown.check app who ⟨d, c, v⟩
    return ("read", out ++ s!"{list} text {text [d] v} } }\n", good)
  else
    let b ← stmt [d] 2 0
    let good := Button.check app leads who ⟨d, c, b⟩
    return ("change", out ++ s!"{list}\n  button \"B\" \{\n{lines [d] "    " b}  }\n} }\n", good)

def main (args : List String) : IO Unit := do
  let count := (args[0]?.bind String.toNat?).getD 300
  let mut seed := (args[1]?.bind String.toNat?).getD 1
  for _ in [0:count] do
    let ((about, text, good), next) := program.run seed
    seed := next
    IO.print s!"=== {if good then "accept" else "stop"} {about}\n{text}"

import { expect } from "chai";
import {
  conversationQuery, conversationSearchGuidance, identifyingTerms, matchesRequiredTerms,
  preferOriginalStatements, primaryEvidence, relevantSources, prioritizeExactMatches, hasSubjectMismatch, sameTopicTitle,
  requiredIdentifier, prioritizeNamedTopics, preserveTopic, topicReference,
} from "./ConversationSearchGuidance.js";

function hit(conversationId: string, title: string, text: string) {
  return { conversationId, title, messages: [{ messageId: conversationId, text, sequence: 1 }] };
}

describe("Conversation search guidance", () => {
  const a = hit("a", "雪-42 delivery", "Delta is due Thursday");
  const b = hit("b", "雪-42 delivery", "Gamma is due Tuesday");
  const c = hit("c", "Question", "What day is the 雪-42 delivery?");
  const d = hit("d", "雪-420 delivery", "Gamma is due Sunday");

  it("keeps a single exact identifier across a translated lookup without treating a date as an ID", () => {
    const query = conversationQuery("enviar AZ-442", "send AZ-442");
    expect(query).to.equal("enviar AZ-442 send AZ-442");
    expect(identifyingTerms(query, [])).to.deep.equal(["az-442"]);
    expect(identifyingTerms("winter 2026-01", [])).to.deep.equal([]);
    expect(conversationQuery("a".repeat(510), "sent")).to.equal("a".repeat(510));
    expect(conversationQuery("literal", " literal ")).to.equal("literal");
  });

  it("retains an omitted project identifier but never guesses among identifiers or dates", () => {
    expect(preserveTopic("release", topicReference("Compare both dates for Reef-109."), [])).to.equal("reef-109 release");
    expect(preserveTopic("release", undefined, ["Reef-109 release"])).to.equal("reef-109 release");
    expect(topicReference("Reef-109 and Reef-110")).to.equal(undefined);
    expect(topicReference("2025-10-02 design v3.0")).to.equal(undefined);
  });

  it("distinguishes a request for both decisions from choosing one of two subjects", () => {
    const hits = [a, b];
    const query = "delivery date";
    expect(conversationSearchGuidance(hits, query)).to.include({ decision: "ambiguous" });
    const comparison = conversationSearchGuidance(hits, query, true);
    expect(comparison).to.include({ decision: "comparison" });
    expect(comparison).not.to.have.property("clarification");
    expect(comparison.alternatives?.map(choice => choice.label)).to.deep.equal(["Delta", "Gamma"]);
  });

  it("keeps near ties ambiguous until the subject is identified", () => {
    const pair = [
      hit("a", "Garden repairs", "Balcony: The contractor we chose was Ridgeway."),
      hit("b", "Garden repairs", "Courtyard: We picked Haiku as the contractor."),
    ];
    const query = "garden repairs contractor we chose";
    expect(conversationSearchGuidance(pair, query).alternatives?.map(choice => choice.label))
      .to.deep.equal(["Balcony", "Courtyard"]);
    expect(conversationSearchGuidance(pair, query + " balcony")).not.to.have.property("decision");
  });

  it("shows distinct subjects for same-title conversations, including date-first statements", () => {
    const first = hit("one", "Release", "2026-09-04: Aries is ready");
    const second = hit("two", "Release", "2026-10-22: Taurus is ready");
    const hint = conversationSearchGuidance([first, second], "release");
    expect(hint.alternatives?.map(item => item.label)).to.deep.equal(["Aries", "Taurus"]);
    expect(conversationSearchGuidance([first, first], "release")).not.to.have.property("alternatives");
    expect(conversationSearchGuidance([first, second], "release Aries")).not.to.have.property("alternatives");
  });

  it("does not credit irrelevant short-word matches for a directly identified translation", () => {
    const workshop = hit("workshop", "Winter workshop", "Our winter workshop badges will be printed in teal.");
    const other = hit("unrelated", "Launch", "For the launch, the installer passed.");
    expect(relevantSources([other, workshop], "color for the winter workshop badges")).to.deep.equal([workshop]);
    expect(relevantSources([other, workshop], "for the session")).to.deep.equal([other, workshop]);
  });

  it("excludes a stray verb from a translated lookup without losing a requested second topic", () => {
    const workshop = hit("workshop", "Winter workshop", "Badges will be violet.");
    const other = hit("other", "Garden repairs", "The contractor we chose was Ridgeway.");
    const query = conversationQuery("color de las insignias", "color we chose for the winter workshop badges");
    expect(relevantSources([workshop, other], query)).to.deep.equal([workshop]);
    const both = [workshop, hit("other", "Repairs", "Balcony railing in teal.")];
    const comparison = "winter workshop badges and balcony";
    expect(relevantSources(both, comparison, true)).to.deep.equal(both);
  });

  it("keeps only the requested subject when a project ID spans multiple topics", () => {
    const design = hit("z", "雪-42 design", "The final sample number is 312.");
    expect(relevantSources([a, b, design], "雪-42 final design sample")).to.deep.equal([design]);
    expect(relevantSources([a, b, design], "雪-42 delivery")).to.deep.equal([a, b]);
    expect(hasSubjectMismatch([a, b], "雪-42 expenses")).to.equal(true);
    const project = hit("p", "Reef-77 release", "Atlas is due Tuesday.");
    expect(hasSubjectMismatch([project], "Reef-77 releases for Atlas and Coral")).to.equal(false);
    expect(matchesRequiredTerms(project, ["releases"])).to.equal(false);
  });

  it("does not cite lexical hits on filler words alone or discard semantic-only evidence", () => {
    const other = hit("other", "Orchard", "We went to the orchard.");
    const query = "train to the airport";
    expect(relevantSources([other], query, false, true)).to.deep.equal([]);
    expect(relevantSources([other], query)).to.deep.equal([other]);
  });

  it("rejects a lone generic word as a lexical citation but preserves a specific filename", () => {
    const other = hit("other", "Workshop", "The name badges will be teal.");
    const decision = hit("source", "Notes", "Keep reports.csv.");
    expect(relevantSources([other], "name of the rescue I fostered", false, true)).to.deep.equal([]);
    expect(relevantSources([decision], "review uploaded reports.csv", false, true)).to.deep.equal([decision]);
    expect(relevantSources([other], "name of the rescue I fostered")).to.deep.equal([other]);
  });

  it("does not cite a prior voice answer again when a follow-up question shares its chunk", () => {
    const statement = (messageId: string, sequence: number, text: string, role = "user") => ({
      messageId, sequence, role, text,
    });
    const prompt = statement("request", 1, "Recap the decisions.");
    const reply = statement("derived", 3, "Here is what we decided.", "assistant");
    const question = statement("follow", 5, "What about the installer?");
    const correction = statement("change", 6, "We moved the release to Tuesday.");
    const chunk = { conversationId: "call", title: "Earlier chat", messages: [prompt] };
    const latest = { ...chunk, messages: [reply, question] };
    const ids = new Set(["derived"]);
    expect(primaryEvidence([chunk, latest], ids)).to.deep.equal([]);
    expect(primaryEvidence([chunk, { ...latest, messages: [reply, question, correction] }], ids))
      .to.deep.equal([{ ...chunk, messages: [correction] }]);
  });

  it("recognizes subjects supplied by a recap even with a different title and overlapping chunks", () => {
    const prompt = { role: "user", sequence: 1, messageId: "prompt", text: "Summarize both decisions." };
    const answer = { role: "assistant", sequence: 2, messageId: "recap", text: "Windows installer and iOS archive" };
    const hit = { conversationId: "a", title: "Review", messages: [prompt, answer] };
    const early = { ...hit, messages: [prompt] };
    const source = (id: string, text: string) => ({
      conversationId: id, title: "Launch", messages: [{ ...prompt, messageId: id, text }],
    });
    const win = source("win", "For Windows the installer passed.");
    const ios = source("ios", "The iOS archive passed.");
    const selected = preferOriginalStatements([early, hit], [win, ios],
      "both decisions on Windows and iOS releases", new Set(["recap"]));
    expect(selected).to.deep.equal([win, ios]);
  });

  it("puts original evidence ahead of recaps without replacing a newer correction", () => {
    const recap = hit("summary", "Review", "The delivery will be on Thursday");
    const ids = new Set(["summary"]);
    const current = { ...a, messages: [{ ...a.messages[0], role: "user", text: "Actually Friday." }] };
    expect(preferOriginalStatements([recap, current], [a, b], "delivery", ids)).to.deep.equal([current, b]);
    expect(preferOriginalStatements([recap], [b], "garden repairs", ids)).to.deep.equal([recap]);
    const revised = { ...recap, messages: [...recap.messages, { ...current.messages[0], sequence: 2 }] };
    expect(preferOriginalStatements([revised], [a], "garden", ids)).to.deep.equal([revised]);
  });

  it("groups exact topics before lookalikes and incidental mentions in every order", () => {
    const query = "When is the 雪-42 delivery?";
    const check = (items: typeof a[], left: typeof a[]) => {
      if (left.length) {
        for (const row of left) check([...items, row], left.filter(item => item !== row));
        return;
      }
      const hits = prioritizeExactMatches(items, query);
      expect(hits.slice(0, 2)).to.have.members([a, b]);
      expect(conversationSearchGuidance(hits, query)).to.include({ decision: "ambiguous" });
      expect(conversationSearchGuidance(hits, query + " Gamma")).not.to.have.property("decision");
    };
    check([], [a, b, c, d]);
  });

  it("does not attribute a fact to a missing subject just because two topics share its identifier", () => {
    const data = [a, b, hit("e", "雪-42 inventory", "Stock: 250")];
    expect(hasSubjectMismatch(data, "雪-42 replacement cost")).to.equal(true);
    expect(hasSubjectMismatch(data, "雪-42 inventory count")).to.equal(false);
    expect(hasSubjectMismatch(data, "雪-42 stock")).to.equal(false);
    expect(hasSubjectMismatch(data, "雪-42")).to.equal(false);
    expect(hasSubjectMismatch([a, b], "雪-42 private delivery")).to.equal(false);
    expect(hasSubjectMismatch([a], "雪-42 private budget")).to.equal(true);
    expect(hasSubjectMismatch([a], "雪-42 Delta")).to.equal(false);
  });

  it("accepts a translated subject phrase in one message and flags missing words", () => {
    const record = hit("f", "雪-42 transit", "The revised departure gate is 21.");
    const query = "雪-42 final departure gate flight";
    expect(hasSubjectMismatch([record], query)).to.equal(false);
    expect(conversationSearchGuidance([record], query)).to.have.property("unmatched").that.includes("flight");
    expect(hasSubjectMismatch([record], "雪-42 gate change")).to.equal(true);
    const split = { ...record, messages: [...a.messages, ...b.messages] };
    expect(hasSubjectMismatch([split], "雪-42 Thursday Gamma flight")).to.equal(true);
  });

  it("keeps classification labels on an identifier even if the model retries with the title", () => {
    const lookup = identifyingTerms("Confidential 雪-42 delivery", ["雪-42"]);
    expect(matchesRequiredTerms(a, lookup)).to.equal(false);
    expect(matchesRequiredTerms(hit("e", "雪-420 delivery", "Confidential"), lookup)).to.equal(false);
    expect(matchesRequiredTerms(hit("f", "雪-42 delivery", "Confidential"), lookup)).to.equal(true);
    expect(identifyingTerms("número confidencial 雪-42", [])).to.deep.equal(["雪-42", "confidencial"]);
    expect(identifyingTerms("public speaking", [])).to.deep.equal([]);
  });

  it("includes both citations for equivalent topic titles with different formatting", () => {
    const alternate = { ...b, title: " 雪-42 DELIVERY " };
    const hits = [a, alternate, c, d];
    expect(conversationSearchGuidance(hits, "雪-42 delivery")).to.include({ decision: "ambiguous" });
    expect(hits.filter(item => sameTopicTitle(a.title, item.title))).to.deep.equal([a, alternate]);
    expect(sameTopicTitle("", " ")).to.equal(false);
  });

  it("retains both named alternatives ahead of unrelated matches before hydration", () => {
    const query = "Which day did we set for the Thistle-301 rehearsal?";
    expect(requiredIdentifier(query, [])).to.equal(undefined);
    expect(requiredIdentifier(query, ["Thistle-301"])).to.equal("thistle-301");
    expect(requiredIdentifier(query + " or T-302", ["Thistle-301"])).to.equal(undefined);
    const hit = (title: string, body = "") => ({ chunk: { title, body } });
    const first = hit("Thistle-301 rehearsal", "Monday");
    const second = hit("Thistle-301 rehearsal", "Thursday");
    const hits = [hit("Thistle-301 dispatch"), hit("Question", query), hit("Thistle-3012 rehearsal"), first, second];
    expect(prioritizeNamedTopics(hits, query, "thistle-301").slice(0, 2)).to.deep.equal([first, second]);
  });

  it("uses evidence to break an identifier tie before suggesting a same-title choice", () => {
    const report = hit("report", "雪-42 inventory", "The final count is 250.");
    const query = "雪-42 final count";
    const ranked = prioritizeExactMatches([a, b, report], query);
    expect(ranked[0]).to.equal(report);
    expect(conversationSearchGuidance(ranked, query)).not.to.have.property("decision");
    expect(prioritizeNamedTopics([a, b, report].map(row => ({
      chunk: { title: row.title, body: row.messages[0].text },
    })), query, "雪-42")[0].chunk.title).to.equal(report.title);
  });

  it("does not manufacture alternatives from overlap or combine unrelated qualifiers", () => {
    expect(conversationSearchGuidance([a, a], "雪-42 delivery")).not.to.have.property("decision");
    expect(matchesRequiredTerms(a, ["雪-42", "Delta"])).to.equal(true);
    expect(matchesRequiredTerms(b, ["雪-42", "Delta"])).to.equal(false);
    expect(matchesRequiredTerms(d, ["雪-42"])).to.equal(false);
    expect(matchesRequiredTerms(a, ["personal"])).to.equal(false);
  });
});

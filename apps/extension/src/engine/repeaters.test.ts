import { describe, expect, it } from "vitest";
import { entryFieldKey, entryIndexOfHeading, isAddControl, isEntrySave, sectionOfHeading } from "./repeaters";
import { formatOf, parseDateValue, renderDate, segmentPart } from "./dates";

describe("repeaters", () => {
  it("section headings", () => {
    expect(sectionOfHeading("Work Experience")).toBe("experience");
    expect(sectionOfHeading("Education")).toBe("education");
    expect(sectionOfHeading("Websites")).toBe("websites");
    expect(sectionOfHeading("My Information")).toBeUndefined();
    expect(entryIndexOfHeading("Work Experience 2")).toBe(2);
  });
  it("add and save controls", () => {
    expect(isAddControl("Add")).toBe(true);
    expect(isAddControl("Add Another")).toBe(true);
    expect(isAddControl("+ Add work experience")).toBe(true);
    expect(isAddControl("Add to cart and submit")).toBe(false);
    expect(isEntrySave("Save")).toBe(true);
    expect(isEntrySave("Save and Continue")).toBe(false);
  });
  it("entry field keys", () => {
    expect(entryFieldKey("Job Title*", "experience")).toBe("title");
    expect(entryFieldKey("Company", "experience")).toBe("company");
    expect(entryFieldKey("I currently work here", "experience")).toBe("current");
    expect(entryFieldKey("From*", "experience")).toBe("startDate");
    expect(entryFieldKey("To", "experience")).toBe("endDate");
    expect(entryFieldKey("Role Description", "experience")).toBe("description");
    expect(entryFieldKey("School or University", "education")).toBe("school");
    expect(entryFieldKey("Field of Study", "education")).toBe("field");
    expect(entryFieldKey("Overall Result (GPA)", "education")).toBe("gpa");
    expect(entryFieldKey("URL", "websites")).toBe("url");
  });
});

describe("dates", () => {
  it("parses common formats", () => {
    expect(parseDateValue("2021-03")).toEqual({ y: 2021, m: 3 });
    expect(parseDateValue("2021-03-15")).toEqual({ y: 2021, m: 3, d: 15 });
    expect(parseDateValue("03/2021")).toEqual({ y: 2021, m: 3 });
    expect(parseDateValue("Mar 2021")).toEqual({ y: 2021, m: 3 });
    expect(parseDateValue("Present")).toBeUndefined();
    expect(parseDateValue("13/2021")).toBeUndefined();
  });
  it("segments", () => {
    expect(segmentPart("dateSectionMonth-input")).toBe("m");
    expect(segmentPart("Year")).toBe("y");
    expect(formatOf(["m", "y"])).toBe("MM/YYYY");
    expect(renderDate(["m", "d", "y"], { y: 2021, m: 3, d: 5 })).toBe("03/05/2021");
  });
});

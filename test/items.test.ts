import { describe, expect, it } from "vitest";
import { splitAmount } from "../src/shared/amounts";
import { choiceKey, guessCategory } from "../src/shared/categories";

describe("guessCategory", () => {
  it.each([
    ["Milk", "dairy-eggs"],
    ["2% milk", "dairy-eggs"],
    ["chocolate milk", "dairy-eggs"],
    ["milk chocolate", "snacks"],
    ["Eggs", "dairy-eggs"],
    ["strawberries", "produce"],
    ["Tomatoes", "produce"],
    ["canned tomatoes", "canned"],
    ["roma tomatoes", "produce"],
    ["green beans", "produce"],
    ["frozen green beans", "frozen"],
    ["black beans", "canned"],
    ["apple juice", "drinks"],
    ["pasta", "pasta-grains"],
    ["whole wheat spaghetti", "pasta-grains"],
    ["pasta sauce", "sauces"],
    ["chicken noodle soup", "canned"],
    ["boneless chicken breasts", "meat-seafood"],
    ["peanut butter", "sauces"],
    ["butter", "dairy-eggs"],
    ["bell peppers", "produce"],
    ["black pepper", "baking-spices"],
    ["ice cream", "frozen"],
    ["loaves of bread", "bakery"],
    ["paper towels", "household"],
    ["napkins for the cake", "household"],
    ["dog shampoo", "pets"],
    ["hot dogs", "meat-seafood"],
    ["hot dog buns", "bakery"],
    ["hot dog mustard", "sauces"],
    ["baby carrots", "produce"],
    ["baby wipes", "baby"],
    ["Clorox wipes", "household"],
    ["jalapeño", "produce"],
    ["M&Ms", "snacks"],
    ["AA batteries", "household"],
    ["toothpaste", "personal-care"],
    ["Tylenol", "health"],
    ["red wine", "alcohol"],
    ["red wine vinegar", "sauces"],
    ["birthday present", "other"],
    ["🎈", "other"],
    ["constructor", "other"],
  ])("%s is %s", (text, category) => {
    expect(guessCategory(text)).toBe(category);
  });
});

describe("choiceKey", () => {
  it("treats spellings of one item as the same", () => {
    expect(choiceKey("  Tomatoes ")).toBe(choiceKey("tomato"));
    expect(choiceKey("Jalapeños")).toBe("jalapeno");
  });

  it("is stable, because the server checks it", () => {
    for (const text of ["Tomatoes", "Glasses", "Dresses", "Swiss cheeses", "Loaves", "Pies", "Asses’ milk", "Buses"]) {
      expect(choiceKey(choiceKey(text))).toBe(choiceKey(text));
    }
  });
});

describe("splitAmount", () => {
  it.each([
    ["2 lb pasta", "pasta", 2, "lb"],
    ["1.5 lbs ground beef", "ground beef", 1.5, "lbs"],
    ["500g flour", "flour", 500, "g"],
    ["1/2 gallon milk", "milk", 0.5, "gallon"],
    ["1 1/2 cups sugar", "sugar", 1.5, "cups"],
    ["3 boxes of cereal", "cereal", 3, "boxes"],
    ["2 dozen eggs", "eggs", 2, "dozen"],
    ["6 bananas", "bananas", 6, ""],
    ["2 x soup", "soup", 2, ""],
    ["Yogurt x4", "Yogurt", 4, ""],
    ["2 can openers", "can openers", 2, ""],
  ])("splits %s", (typed, text, quantity, unit) => {
    expect(splitAmount(typed)).toEqual({ text, quantity, unit });
  });

  it.each(["Milk", "2% milk", "7 up", "7up", "5 hour energy", "3 in 1 oil", "409 cleaner", "0 sugar", "12", "1/0 pasta"])(
    "leaves %s alone",
    (typed) => {
      expect(splitAmount(typed)).toEqual({ text: typed, quantity: null, unit: "" });
    },
  );
});

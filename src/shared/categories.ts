/** Built-in categories, in the order most supermarkets are laid out. */
export const CATEGORIES = [
  { id: "produce", name: "Fruit and vegetables" },
  { id: "bakery", name: "Bakery" },
  { id: "deli", name: "Deli" },
  { id: "meat-seafood", name: "Meat and seafood" },
  { id: "dairy-eggs", name: "Dairy and eggs" },
  { id: "breakfast", name: "Breakfast" },
  { id: "pasta-grains", name: "Pasta, rice and grains" },
  { id: "canned", name: "Cans and soups" },
  { id: "sauces", name: "Sauces and condiments" },
  { id: "baking-spices", name: "Baking and spices" },
  { id: "snacks", name: "Snacks and sweets" },
  { id: "drinks", name: "Drinks" },
  { id: "alcohol", name: "Beer, wine and spirits" },
  { id: "frozen", name: "Frozen" },
  { id: "household", name: "Household" },
  { id: "personal-care", name: "Personal care" },
  { id: "health", name: "Health" },
  { id: "baby", name: "Baby" },
  { id: "pets", name: "Pets" },
  { id: "other", name: "Other" },
] as const;

export type CategoryId = (typeof CATEGORIES)[number]["id"];

export const categoryName = (id: CategoryId): string =>
  CATEGORIES.find((c) => c.id === id)!.name;

export const isCategory = (value: unknown): value is CategoryId =>
  CATEGORIES.some((c) => c.id === value);

/** Comma-separated names. Longer names win over shorter ones: "peanut butter" beats "butter". */
const WORDS: Record<Exclude<CategoryId, "other">, string> = {
  produce: `apple, apricot, artichoke, arugula, asparagus, avocado, banana, basil, beet, bell pepper,
    berry, blackberry, blueberry, bok choy, broccoli, brussels sprout, butternut squash, cabbage,
    cantaloupe, carrot, baby carrot, cauliflower, celery, chard, cherry, cherry tomato, chive,
    cilantro, clementine, coconut, collard green, coriander, corn on the cob, courgette, cranberry,
    cucumber, date, dill, eggplant, aubergine, endive, fennel, fig, fruit, garlic, ginger, grape,
    grapefruit, green bean, green onion, green pepper, red pepper, herb, honeydew, jalapeno, kale,
    kiwi, leek, lemon, lettuce, lime, mandarin, mango, melon, mint, mushroom, nectarine, okra, onion,
    orange, papaya, parsley, parsnip, pea pod, peach, pear, pepper, persimmon, pineapple, plantain,
    plum, pomegranate, potato, pumpkin, radish, raspberry, rhubarb, romaine, rosemary, rutabaga,
    salad, salad mix, scallion, shallot, snap pea, snow pea, spinach, baby spinach, sprout, squash,
    strawberry, sweet potato, swiss chard, tangerine, thyme, tofu, tomato, turnip, vegetable, veggie,
    watercress, watermelon, yam, zucchini, sweet corn`,
  bakery: `bagel, baguette, bread, brioche, bun, cake, birthday cake, ciabatta, cornbread, croissant,
    cupcake, danish, donut, doughnut, english muffin, flatbread, focaccia, hamburger bun, hot dog bun,
    loaf, muffin, naan, pastry, pie, pita, roll, dinner roll, scone, sourdough, tortilla, wrap,
    garlic bread, burger bun`,
  deli: `cold cut, coleslaw, deli meat, guacamole, ham, hummus, lunch meat, pastrami, pepperoni,
    potato salad, prosciutto, rotisserie chicken, salami, sliced turkey, bologna, olive, pate`,
  "meat-seafood": `bacon, beef, bratwurst, brisket, burger, chicken, chicken breast, chicken thigh,
    chorizo, clam, cod, crab, duck, fish, ground beef, ground turkey, halibut, hamburger, hot dog,
    lamb, lobster, meat, meatball, mince, mussel, oyster, pork, pork chop, prawn, rib, roast, salmon,
    sausage, scallop, shrimp, sirloin, steak, tilapia, trout, turkey, veal, wing, chicken wing`,
  "dairy-eggs": `almond milk, brie, butter, buttermilk, cheddar, cheese, cottage cheese, cream,
    cream cheese, creamer, coffee creamer, egg, feta, goat cheese, gouda, greek yogurt, half and half,
    heavy cream, kefir, margarine, milk, chocolate milk, coconut milk yogurt, mozzarella, oat milk,
    parmesan, provolone, ricotta, sour cream, soy milk, string cheese, swiss cheese, whipped cream,
    whipping cream, yoghurt, yogurt, shredded cheese`,
  breakfast: `cereal, cheerio, granola, granola bar, breakfast bar, maple syrup, syrup, oat, oatmeal,
    pancake mix, pop tart, waffle mix, muesli, porridge`,
  "pasta-grains": `barley, couscous, egg noodle, fettuccine, gnocchi, lasagna, lentil, linguine,
    mac and cheese, macaroni, noodle, orzo, pasta, penne, polenta, quinoa, ramen, ravioli, rice,
    rigatoni, spaghetti, tortellini, bulgur, farro, dried bean, taco shell`,
  canned: `baked bean, bean, black bean, broth, chicken broth, beef broth, vegetable broth, chickpea,
    chili, canned corn, canned tomato, coconut milk, corn, crushed tomato, diced tomato,
    garbanzo bean, kidney bean, pea, pinto bean, refried bean, sardine, soup, chicken soup,
    chicken noodle soup, tomato soup, spam, stock, chicken stock, tomato paste, tomato puree, tuna`,
  sauces: `alfredo sauce, barbecue sauce, bbq sauce, chutney, dressing, salad dressing, fish sauce,
    gravy, honey, horseradish, hot sauce, jam, jelly, ketchup, marinade, marinara, mayo, mayonnaise,
    mustard, nutella, olive oil, almond butter, peanut butter, pasta sauce, pesto, pickle, relish,
    salsa, sauce, soy sauce, spaghetti sauce, sriracha, tahini, tartar sauce, teriyaki, tomato sauce,
    vinegar, balsamic vinegar, worcestershire sauce, pizza sauce, apple sauce, applesauce, oil,
    vegetable oil, canola oil, sesame oil, avocado oil, coconut oil, cranberry sauce`,
  "baking-spices": `baking powder, baking soda, bay leaf, black pepper, bread crumb, breadcrumb,
    brown sugar, cake mix, brownie mix, chili powder, chocolate chip, cinnamon, clove, cocoa,
    cocoa powder, condensed milk, cooking spray, cornmeal, cornstarch, cumin, curry powder,
    evaporated milk, extract, flour, food coloring, frosting, garlic powder, ground ginger,
    icing sugar, italian seasoning, nutmeg, onion powder, oregano, paprika, peppercorn,
    powdered sugar, pumpkin puree, salt, sea salt, seasoning, taco seasoning, shortening, spice,
    sprinkle, stevia, sugar, sweetener, turmeric, vanilla, vanilla extract, yeast, pie crust`,
  snacks: `almond, candy, candy bar, cashew, chip, potato chip, tortilla chip, chocolate, cookie,
    cracker, dried fruit, fruit snack, goldfish, graham cracker, gum, gummy bear, jerky, beef jerky,
    marshmallow, mixed nut, nut, oreo, peanut, pecan, pistachio, popcorn, pretzel, protein bar,
    pudding, raisin, rice cake, rice krispies treat, snack, trail mix, walnut, crisp, sunflower seed,
    jello, licorice, m and ms, seaweed`,
  drinks: `apple cider, club soda, coffee, coffee bean, coffee filter, coffee pod, coke, cola,
    diet coke, energy drink, espresso, gatorade, ginger ale, hot chocolate, ice tea, iced tea, juice,
    apple juice, orange juice, cranberry juice, lemon juice, lime juice, k cup, kombucha, lemonade,
    pepsi, powerade, seltzer, soda, sparkling water, sprite, tea, tea bag, green tea, tonic,
    tonic water, water, water bottle, coconut water, protein shake, root beer, dr pepper, 7up, 7 up`,
  alcohol: `ale, beer, bourbon, champagne, cider, hard cider, hard seltzer, gin, ipa, lager, liquor,
    prosecco, rum, sake, tequila, vermouth, vodka, whiskey, whisky, wine, red wine, white wine`,
  frozen: `chicken nugget, fish stick, french fry, hash brown, ice, ice cream, ice pop, pizza,
    popsicle, sherbet, sorbet, tater tot, tv dinner, waffle, eggo, pierogi, gelato`,
  household: `air filter, air freshener, aluminum foil, battery, bleach, broom, bulb, candle, cleaner,
    cling film, detergent, dish soap, dishwasher detergent, dishwasher pod, dishwasher tablet,
    dryer sheet, extension cord, fabric softener, foil, furniture polish, garbage bag, glue,
    kitchen roll, laundry detergent, laundry pod, laundry soap, light bulb, lightbulb, match, mop,
    napkin, paper plate, paper towel, parchment paper, plastic bag, plastic cup, plastic wrap,
    sandwich bag, saran wrap, sponge, stain remover, storage bag, tape, tin foil, toilet cleaner,
    toilet paper, trash bag, vacuum bag, wax paper, windex, wrapping paper, ziploc, ziploc bag, clorox,
    clorox wipe, disinfecting wipe, plastic fork, plastic spoon, straw, toothpick, lysol, tide,
    paper cup, freezer bag, can opener`,
  "personal-care": `aftershave, body wash, chapstick, comb, conditioner, cotton ball, cotton swab,
    deodorant, face wash, floss, dental floss, hair dye, hair gel, hair spray, hairbrush, hairspray,
    hand soap, kleenex, lip balm, lotion, makeup, mascara, moisturizer, mouthwash, nail polish, pad,
    q tip, razor, razor blade, shampoo, shaving cream, soap, sunscreen, tampon, tissue, toothbrush,
    toothpaste, body lotion, hand sanitizer, sanitizer, shower gel, nail clipper`,
  health: `advil, allergy medicine, allergy pill, antacid, aspirin, band aid, bandage, benadryl,
    cold medicine, cough drop, cough syrup, first aid kit, ibuprofen, medicine, melatonin,
    multivitamin, neosporin, nyquil, paracetamol, pepto bismol, prescription, probiotic,
    protein powder, thermometer, tums, tylenol, vitamin, eye drop, claritin, zyrtec`,
  baby: `baby food, baby formula, baby wipe, diaper, diaper cream, formula, nappy, pacifier,
    pull up, wipe, sippy cup, baby bottle, baby shampoo, baby powder`,
  pets: `bird seed, cat food, cat litter, cat treat, dog bone, dog food, dog treat, fish food,
    flea treatment, kibble, kitty litter, litter, pet food, poop bag, puppy pad, dog toy, cat toy`,
};

/** A word that settles the category on its own, wherever it appears: "frozen peas", "dog shampoo". */
const DECISIVE: Record<string, CategoryId> = {
  frozen: "frozen",
  canned: "canned",
  tinned: "canned",
  dog: "pets",
  puppy: "pets",
  cat: "pets",
  kitten: "pets",
};

/** "berries" to "berry", "tomatoes" to "tomato", "boxes" to "box", "eggs" to "egg". */
function singular(word: string): string {
  if (word.length < 4 || /(ss|us|is)$/.test(word)) return word;
  if (word.endsWith("ies")) return word.length > 4 ? `${word.slice(0, -3)}y` : word.slice(0, -1);
  if (/(o|x|z|ch|sh|ss)es$/.test(word)) return word.slice(0, -2);
  if (/leaves$|loaves$/.test(word)) return `${word.slice(0, -3)}f`;
  return word.replace(/s$/, "");
}

const words = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f'’]/g, "")
    .replace(/&/g, " and ")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map(singular);

const DICTIONARY = new Map<string, CategoryId>();
let longest = 1;
for (const [category, names] of Object.entries(WORDS)) {
  for (const name of names.split(",")) {
    const key = words(name);
    longest = Math.max(longest, key.length);
    DICTIONARY.set(key.join(" "), category as CategoryId);
  }
}

/** The form of an item name under which a group's choice of category is remembered. */
export const choiceKey = (text: string): string => words(text).join(" ");

/**
 * Guesses a category from the item's name. It runs on the device, so adding an item needs no extra
 * request. In English the thing itself comes last, so the last known name wins: "red wine vinegar"
 * is a vinegar. Among names ending on the same word, the longest wins.
 */
export function guessCategory(text: string): CategoryId {
  // "napkins for the cake" is about napkins.
  const all = words(text.replace(/\s(for|to go with|from)\s.*$/i, ""));
  const decisive = all.find((word, i) => {
    return Object.hasOwn(DECISIVE, word) && !(word === "dog" && all[i - 1] === "hot");
  });
  if (decisive === "frozen") return "frozen";
  for (let end = all.length; end > 0; end--) {
    for (let start = Math.max(0, end - longest); start < end; start++) {
      const found = DICTIONARY.get(all.slice(start, end).join(" "));
      if (found) return decisive && end - start === 1 ? DECISIVE[decisive]! : found;
    }
  }
  return decisive ? DECISIVE[decisive]! : "other";
}

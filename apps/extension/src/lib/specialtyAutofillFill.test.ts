/**
 * Owned EN fixtures (not third-party HTML): classify + fill for loyalty / vehicle / travel.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { JSDOM } from "jsdom";

function installDomGlobals(window: Window & typeof globalThis): void {
  Object.assign(globalThis, {
    window,
    document: window.document,
    Document: window.Document,
    HTMLInputElement: window.HTMLInputElement,
    HTMLTextAreaElement: window.HTMLTextAreaElement,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Node: window.Node,
    InputEvent: window.InputEvent,
    Event: window.Event,
  });
  window.HTMLElement.prototype.getClientRects = function getClientRects() {
    return {
      length: 1,
      0: {
        width: 120,
        height: 32,
        top: 0,
        left: 0,
        bottom: 32,
        right: 120,
        x: 0,
        y: 0,
        toJSON() {
          return {};
        },
      },
      item(i: number) {
        return i === 0 ? this[0] : null;
      },
      *[Symbol.iterator]() {
        yield this[0];
      },
    } as unknown as DOMRectList;
  };
}

async function loadFillModule(stamp: string) {
  return import(`./loginFormFields.ts?specialty=${stamp}`);
}

async function loadClassifyModule(stamp: string) {
  return import(`./autofillFieldClassify.ts?specialty=${stamp}`);
}

describe("specialty autofill fill mapping (loyalty / vehicle / travel)", () => {
  it("fills loyalty_card form fields and skips password / hidden", async () => {
    const stamp = String(Date.now());
    const dom = new JSDOM(
      `<!DOCTYPE html><html><body>
        <form id="loyalty">
          <label for="member">Membership number</label>
          <input id="member" name="memberNumber" type="text" />
          <label for="program">Loyalty program</label>
          <input id="program" name="loyaltyProgram" type="text" />
          <label for="barcode">Barcode</label>
          <input id="barcode" name="barcode" type="text" />
          <input id="secret" name="password" type="password" />
          <input id="hidden-member" name="memberNumberHidden" type="hidden" value="" />
        </form>
      </body></html>`,
      { url: "https://example.test/loyalty" },
    );
    const { window } = dom;
    installDomGlobals(window);

    const { fillAutofillValues } = await loadFillModule(stamp);
    const { classifyAutofillInput, collectInputHints } = await loadClassifyModule(stamp);

    assert.equal(
      classifyAutofillInput(collectInputHints(window.document.querySelector("#member")!)),
      "loyalty-card-number",
    );

    // Broker strips login keys for specialty categories before fill — simulate that map.
    const filled = fillAutofillValues(window.document, {
      "loyalty-card-number": "555001",
      "loyalty-provider": "Miles&Go",
      "loyalty-barcode": "BC-9",
    });
    assert.ok(filled >= 3);
    assert.equal((window.document.querySelector("#member") as HTMLInputElement).value, "555001");
    assert.equal((window.document.querySelector("#program") as HTMLInputElement).value, "Miles&Go");
    assert.equal((window.document.querySelector("#barcode") as HTMLInputElement).value, "BC-9");
    assert.equal((window.document.querySelector("#secret") as HTMLInputElement).value, "");
    assert.equal((window.document.querySelector("#hidden-member") as HTMLInputElement).value, "");
  });

  it("fills vehicle form fields from semantic map", async () => {
    const stamp = `${Date.now()}-vehicle`;
    const dom = new JSDOM(
      `<!DOCTYPE html><html><body>
        <form id="vehicle">
          <label for="plate">License plate</label>
          <input id="plate" name="licensePlate" type="text" />
          <label for="vin">VIN</label>
          <input id="vin" name="vin" type="text" />
          <label for="make">Make / model</label>
          <input id="make" name="makeModel" type="text" />
          <label for="policy">Insurance policy</label>
          <input id="policy" name="policyNumber" type="text" />
        </form>
      </body></html>`,
      { url: "https://example.test/vehicle" },
    );
    const { window } = dom;
    installDomGlobals(window);

    const { fillAutofillValues } = await loadFillModule(stamp);
    const filled = fillAutofillValues(window.document, {
      "vehicle-plate": "A123BC77",
      "vehicle-vin": "JTDBR32E720123456",
      "vehicle-make-model": "Toyota Camry",
      "vehicle-insurance-policy-number": "POL-1",
    });
    assert.ok(filled >= 4);
    assert.equal((window.document.querySelector("#plate") as HTMLInputElement).value, "A123BC77");
    assert.equal((window.document.querySelector("#vin") as HTMLInputElement).value, "JTDBR32E720123456");
    assert.equal((window.document.querySelector("#make") as HTMLInputElement).value, "Toyota Camry");
    assert.equal((window.document.querySelector("#policy") as HTMLInputElement).value, "POL-1");
  });

  it("fills travel_booking form fields from semantic map", async () => {
    const stamp = `${Date.now()}-travel`;
    const dom = new JSDOM(
      `<!DOCTYPE html><html><body>
        <form id="travel">
          <label for="pnr">Booking reference</label>
          <input id="pnr" name="pnr" type="text" />
          <label for="flight">Flight number</label>
          <input id="flight" name="flightNumber" type="text" />
          <label for="from">From</label>
          <input id="from" name="from" type="text" />
          <label for="to">To</label>
          <input id="to" name="to" type="text" />
          <label for="carrier">Carrier</label>
          <input id="carrier" name="carrier" type="text" />
        </form>
      </body></html>`,
      { url: "https://example.test/travel" },
    );
    const { window } = dom;
    installDomGlobals(window);

    const { fillAutofillValues } = await loadFillModule(stamp);
    const filled = fillAutofillValues(window.document, {
      "travel-booking-reference": "ABC123",
      "travel-trip-number": "SU100",
      "travel-from": "SVO",
      "travel-to": "LED",
      "travel-carrier": "Aeroflot",
    });
    assert.ok(filled >= 5);
    assert.equal((window.document.querySelector("#pnr") as HTMLInputElement).value, "ABC123");
    assert.equal((window.document.querySelector("#flight") as HTMLInputElement).value, "SU100");
    assert.equal((window.document.querySelector("#from") as HTMLInputElement).value, "SVO");
    assert.equal((window.document.querySelector("#to") as HTMLInputElement).value, "LED");
    assert.equal((window.document.querySelector("#carrier") as HTMLInputElement).value, "Aeroflot");
  });

  it("splits card expiry across separate month/year fields and keeps MM/YY combined", async () => {
    const stamp = `${Date.now()}-cc-exp`;
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <form id="pay2">
          <input id="cn" name="card_number" autocomplete="cc-number" />
          <input id="em" name="month" maxlength="2" />
          <input id="ey" name="year" maxlength="2" placeholder="YY" />
          <input id="exp" name="cardExpiry" autocomplete="cc-exp" />
        </form>
      </body></html>`,
    );
    const { window } = dom;
    installDomGlobals(window);
    const { fillAutofillValues } = await loadFillModule(stamp);
    fillAutofillValues(window.document, {
      "cc-number": "4111111111111111",
      "cc-exp": "12 / 28",
    });
    assert.equal((window.document.querySelector("#em") as HTMLInputElement).value, "12");
    assert.equal((window.document.querySelector("#ey") as HTMLInputElement).value, "28");
    assert.equal((window.document.querySelector("#exp") as HTMLInputElement).value, "12 / 28");
  });

  it("pay.html: autocomplete=cc-exp + placeholder MM/YY gets the combined expiry", async () => {
    const stamp = `${Date.now()}-pay-combined-exp`;
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <form id="pay">
          <input id="cc-exp" name="cc-exp" autocomplete="cc-exp" placeholder="MM/YY" />
        </form>
      </body></html>`,
    );
    const { window } = dom;
    installDomGlobals(window);
    const { fillAutofillValues } = await loadFillModule(stamp);
    fillAutofillValues(window.document, { "cc-exp": "12/28" });
    assert.equal((window.document.querySelector("#cc-exp") as HTMLInputElement).value, "12/28");
  });

  it("fills db-username when label is User and name is db_user", async () => {
    const stamp = `${Date.now()}-db-user`;
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <form id="db">
          <label for="user">User</label>
          <input id="user" name="db_user" />
          <input id="host" name="db_host" />
          <input id="pass" name="db_password" type="password" />
        </form>
      </body></html>`,
    );
    const { window } = dom;
    installDomGlobals(window);
    const { fillAutofillValues } = await loadFillModule(stamp);
    fillAutofillValues(window.document, {
      "db-username": "dbadmin",
      "db-server": "db.example.com",
      "db-password": "s3cret",
    });
    assert.equal((window.document.querySelector("#user") as HTMLInputElement).value, "dbadmin");
    assert.equal((window.document.querySelector("#host") as HTMLInputElement).value, "db.example.com");
    assert.equal((window.document.querySelector("#pass") as HTMLInputElement).value, "s3cret");
  });

  it("fills given-name from full name and never throws on free-text country", async () => {
    const stamp = `${Date.now()}-name-country`;
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <form id="profile">
          <input id="fname" name="fname" autocomplete="given-name" />
          <input id="lname" name="lname" autocomplete="family-name" />
          <input id="mname" name="mname" autocomplete="additional-name" />
          <input id="country" name="issuing_country" autocomplete="country" />
          <input id="pnum" name="passportNumber" />
        </form>
      </body></html>`,
    );
    const { window } = dom;
    installDomGlobals(window);
    const { fillAutofillValues, applyPageLocaleAddressFormat } = await loadFillModule(stamp);
    assert.doesNotThrow(() => applyPageLocaleAddressFormat({ country: "Russia" }, "en"));
    assert.doesNotThrow(() => applyPageLocaleAddressFormat({ country: "Россия" }, "ru"));
    const filled = fillAutofillValues(window.document, {
      name: "Имя Отчество Фамилия",
      country: "Russia",
      "passport-number": "4510123456",
    });
    assert.ok(filled >= 4);
    assert.equal((window.document.querySelector("#fname") as HTMLInputElement).value, "Имя");
    assert.equal((window.document.querySelector("#mname") as HTMLInputElement).value, "Отчество");
    assert.equal((window.document.querySelector("#lname") as HTMLInputElement).value, "Фамилия");
    assert.ok((window.document.querySelector("#country") as HTMLInputElement).value.length > 0);
    assert.equal((window.document.querySelector("#pnum") as HTMLInputElement).value, "4510123456");
  });

  it("profile.html: given-name gets only Petr when vault given-name holds full FIO", async () => {
    const stamp = `${Date.now()}-profile-fname`;
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <form id="profile">
          <input id="fname" name="fname" autocomplete="given-name" />
          <input id="lname" name="lname" autocomplete="family-name" />
        </form>
      </body></html>`,
    );
    const { window } = dom;
    installDomGlobals(window);
    const { fillAutofillValues } = await loadFillModule(stamp);
    fillAutofillValues(window.document, {
      "given-name": "Petr Sergeevich Sidorov",
      "family-name": "Sidorov",
      name: "Petr Sergeevich Sidorov",
    });
    assert.equal((window.document.querySelector("#fname") as HTMLInputElement).value, "Petr");
    assert.equal((window.document.querySelector("#lname") as HTMLInputElement).value, "Sidorov");

    (window.document.querySelector("#fname") as HTMLInputElement).value = "";
    (window.document.querySelector("#lname") as HTMLInputElement).value = "";
    fillAutofillValues(window.document, {
      "given-name": "Пётр Сергеевич Сидоров",
      "family-name": "Сидоров",
      name: "Пётр Сергеевич Сидоров",
    });
    assert.equal((window.document.querySelector("#fname") as HTMLInputElement).value, "Пётр");
    assert.equal((window.document.querySelector("#lname") as HTMLInputElement).value, "Сидоров");
  });

  it("overlay path: suppressed autocomplete=off still fills Petr / Mary Ann from structured parts", async () => {
    const stamp = `${Date.now()}-profile-suppress-ac`;
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <form id="profile">
          <label for="fname">First name</label>
          <input id="fname" name="fname" autocomplete="off" data-okkey-autocomplete="given-name" />
          <label for="lname">Last name</label>
          <input id="lname" name="lname" autocomplete="family-name" />
        </form>
      </body></html>`,
    );
    const { window } = dom;
    installDomGlobals(window);
    const { fillAutofillValues } = await loadFillModule(stamp);
    const { classifyAutofillInput, collectInputHints } = await loadClassifyModule(`${stamp}-c`);

    const fname = window.document.querySelector("#fname") as HTMLInputElement;
    const lname = window.document.querySelector("#lname") as HTMLInputElement;
    assert.equal(classifyAutofillInput(collectInputHints(fname)), "given-name");
    assert.equal(classifyAutofillInput(collectInputHints(lname)), "family-name");

    // QA Personal 311 — structured given / additional / family
    fillAutofillValues(window.document, {
      "given-name": "Petr",
      "additional-name": "Sergeevich",
      "family-name": "Sidorov",
      name: "Petr Sergeevich Sidorov",
    });
    assert.equal(fname.value, "Petr");
    assert.equal(lname.value, "Sidorov");

    fname.value = "";
    lname.value = "";
    // QA Mary Ann 311 — compound given-name must stay intact
    fillAutofillValues(window.document, {
      "given-name": "Mary Ann",
      "family-name": "Baker",
      name: "Mary Ann Baker",
    });
    assert.equal(fname.value, "Mary Ann");
    assert.equal(lname.value, "Baker");
  });

  it("label First name alone (no autocomplete) classifies and fills given-name only", async () => {
    const stamp = `${Date.now()}-first-name-label`;
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <form id="profile">
          <label for="fname">First name</label>
          <input id="fname" name="fname" />
          <label for="lname">Last name</label>
          <input id="lname" name="lname" />
        </form>
      </body></html>`,
    );
    const { window } = dom;
    installDomGlobals(window);
    const { fillAutofillValues } = await loadFillModule(stamp);
    const { classifyAutofillInput, collectInputHints } = await loadClassifyModule(`${stamp}-c`);
    assert.equal(
      classifyAutofillInput(collectInputHints(window.document.querySelector("#fname")!)),
      "given-name",
    );
    assert.equal(
      classifyAutofillInput(collectInputHints(window.document.querySelector("#lname")!)),
      "family-name",
    );
    fillAutofillValues(window.document, {
      "given-name": "Petr",
      "additional-name": "Sergeevich",
      "family-name": "Sidorov",
      name: "Petr Sergeevich Sidorov",
    });
    assert.equal((window.document.querySelector("#fname") as HTMLInputElement).value, "Petr");
    assert.equal((window.document.querySelector("#lname") as HTMLInputElement).value, "Sidorov");
  });
});

import { expect, test, type Page } from "@playwright/test";

type MockControls = {
  reset: (reload?: boolean) => Promise<void>;
  setScenario: (name: string) => void;
  updateNftEdition: (input: {
    nftId: string;
    editionId: string;
    priceEth?: string;
    availableQuantity?: number;
  }) => { eventId: string };
  disconnectRealtimeClients: () => number;
  replayNftEvent: (eventId: string) => void;

  emitOrderUpdate: (input: {
    orderId: string;
    status: "pending" | "confirmed" | "rejected";
    version: number;
  }) => { eventId: string; version: number };

  replayOrderEvent: (eventId: string) => void;
};

async function resetMocks(page: Page) {
  await page.goto("/");

  await expect
    .poll(() =>
      page.evaluate(() =>
        Boolean((window as Window & { mocks?: MockControls }).mocks),
      ),
    )
    .toBe(true);

  await page.evaluate(async () => {
    const mocks = (window as Window & { mocks?: MockControls }).mocks;
    if (!mocks) throw new Error("Os mocks MSW não foram iniciados");
    await mocks.reset(false);
  });

  await page.reload();
}

async function setScenario(page: Page, scenario: string) {
  await page.evaluate((value) => {
    const mocks = (window as Window & { mocks?: MockControls }).mocks;
    if (!mocks) throw new Error("MSW indisponível");
    mocks.setScenario(value);
  }, scenario);
}

async function addFirstNft(page: Page) {
  await page.goto("/nfts/nft-01");
  await expect(
    page.getByRole("heading", { name: /Ape Jaqueta Verde #01/i }),
  ).toBeVisible();
  await page.getByRole("button", { name: /Adicionar ao carrinho/i }).click();
  await expect(page).toHaveURL(/\/cart(?:\?|$)/);
  await expect(
    page.getByRole("link", { name: "Ir para pagamento" }),
  ).toBeVisible();
}

async function loginFromCart(page: Page) {
  await page.getByRole("link", { name: "Ir para pagamento" }).click();
  await expect(page).toHaveURL(/\/login/);

  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "E-mail" }).fill("ana@example.com");
  await dialog.locator('input[name="password"]').fill("Senha123!");
  await dialog.getByRole("button", { name: "Entrar", exact: true }).click();

  await expect(page).toHaveURL(/\/checkout/);
  await expect(page.getByRole("heading", { name: "Pagamento" })).toBeVisible();
}

async function preparePayment(page: Page) {
  await page.getByLabel("Carteira cadastrada").selectOption("wallet-ana-1");
  await page
    .getByRole("button", { name: "Simular conexão da carteira" })
    .click();
  const review = page.getByRole("button", {
    name: "Revalidar e revisar compra",
  });
  await expect(review).toBeEnabled();
  await review.click();
  await expect(
    page.getByRole("button", { name: "Confirmar pagamento" }),
  ).toBeVisible();
}

async function expectConfirmedReceipt(page: Page) {
  await expect(page).toHaveURL(/\/orders\/[^/]+\/confirmation/);
  await expect(
    page.getByRole("heading", { name: "Compra confirmada!" }),
  ).toBeVisible();
  await expect(page.getByText("Confirmado", { exact: true })).toBeVisible();
}

async function countStoredOrders(page: Page) {
  return page.evaluate(() => {
    const raw = localStorage.getItem("frontend-challenge:mock-db");
    if (!raw) throw new Error("Banco MSW ausente");
    return (JSON.parse(raw) as { orders: unknown[] }).orders.length;
  });
}

async function getStoredOrder(
  page: Page,
  orderId: string,
): Promise<{ id: string; status: string; version: number }> {
  return page.evaluate((id) => {
    const raw = localStorage.getItem("frontend-challenge:mock-db");

    if (!raw) {
      throw new Error("Banco MSW ausente");
    }

    const db = JSON.parse(raw) as {
      orders: Array<{
        id: string;
        status: string;
        version: number;
      }>;
    };

    const order = db.orders.find((item) => item.id === id);

    if (!order) {
      throw new Error(`Pedido ${id} não encontrado no banco mock`);
    }

    return order;
  }, orderId);
}

async function getStoredOrderIdByStatus(
  page: Page,
  status: string,
): Promise<string> {
  return page.evaluate((targetStatus) => {
    const raw = localStorage.getItem("frontend-challenge:mock-db");

    if (!raw) {
      throw new Error("Banco MSW ausente");
    }

    const db = JSON.parse(raw) as {
      orders: Array<{
        id: string;
        status: string;
      }>;
    };

    const order = db.orders.find((item) => item.status === targetStatus);

    if (!order) {
      throw new Error(
        `Nenhum pedido com status "${targetStatus}" foi encontrado`,
      );
    }

    return order.id;
  }, status);
}

test.beforeEach(async ({ page }) => {
  await resetMocks(page);
});

test("01 - compra completa: catálogo até recibo persistido", async ({
  page,
}) => {
  await addFirstNft(page);
  await loginFromCart(page);
  await preparePayment(page);

  await page.getByRole("button", { name: "Confirmar pagamento" }).click();
  await expectConfirmedReceipt(page);
  expect(await countStoredOrders(page)).toBe(1);

  await page.reload();
  await expectConfirmedReceipt(page);
});

test("02 - carrinho persiste após F5 e login; cupom altera a cotação", async ({
  page,
}) => {
  await addFirstNft(page);

  const items = page.getByRole("list", { name: "Itens do carrinho" });
  await items.getByLabel("Quantidade").selectOption("2");
  await expect(items.getByLabel("Quantidade")).toHaveValue("2");

  await page.reload();
  await expect(items.getByLabel("Quantidade")).toHaveValue("2");

  await loginFromCart(page);
  await page.goto("/cart");
  await expect(items.getByLabel("Quantidade")).toHaveValue("2");

  await page.getByLabel("Cupom de desconto").fill("BEMVINDO10");
  await page.getByRole("button", { name: "Aplicar" }).click();
  await expect(page.getByText("Cupom BEMVINDO10 aplicado.")).toBeVisible();

  await expect(
    page.getByRole("list", { name: "Itens do carrinho" }),
  ).toContainText("Ape Jaqueta Verde");
  await expect(
    page.getByRole("complementary", { name: "Resumo do carrinho" }),
  ).toContainText("0.238 ETH");
});

test("03 - pagamento recusado: clique repetido não duplica pedido", async ({
  page,
}) => {
  await addFirstNft(page);
  await loginFromCart(page);
  await preparePayment(page);
  await setScenario(page, "payment-refused");

  const confirm = page.getByRole("button", { name: "Confirmar pagamento" });
  await expect(confirm).toBeEnabled();

  await confirm.evaluate((element: HTMLButtonElement) => {
    element.click();
    element.click();
  });

  await expect(page.getByText(/Pagamento recusado pela rede/i)).toBeVisible();
  expect(await countStoredOrders(page)).toBe(1);
});

test("04 - timeout: recupera o mesmo pedido após refresh", async ({ page }) => {
  test.setTimeout(60_000);

  await addFirstNft(page);
  await loginFromCart(page);
  await preparePayment(page);
  await setScenario(page, "order-timeout");

  await page.getByRole("button", { name: "Confirmar pagamento" }).click();

  await expect
    .poll(
      async () => {
        return page.evaluate(() => {
          const raw = localStorage.getItem("frontend-challenge:mock-db");

          const pending = localStorage.getItem(
            "frontend-challenge:pending-order:user-ana",
          );

          if (!raw || !pending) return false;

          const database = JSON.parse(raw) as {
            orders: Array<{ status: string }>;
          };

          return (
            database.orders.length === 1 &&
            database.orders[0].status === "confirmed"
          );
        });
      },
      { timeout: 15_000 },
    )
    .toBe(true);

  await page.reload();

  await expectConfirmedReceipt(page);

  expect(await countStoredOrders(page)).toBe(1);

  await expect
    .poll(() =>
      page.evaluate(() =>
        localStorage.getItem("frontend-challenge:pending-order:user-ana"),
      ),
    )
    .toBeNull();
});

test("05 - preço via Socket.IO exige nova revisão antes de pagar", async ({
  page,
}) => {
  await addFirstNft(page);
  await loginFromCart(page);
  await preparePayment(page);

  await page.evaluate(() => {
    const mocks = (window as Window & { mocks?: MockControls }).mocks;
    if (!mocks) throw new Error("MSW indisponível");

    mocks.updateNftEdition({
      nftId: "nft-01",
      editionId: "nft-01-standard",
      priceEth: "1.55",
    });
  });

  const quote = page.getByRole("complementary", {
    name: "Revisão do pagamento",
  });

  await expect(quote).toContainText("1.55 ETH");

  const alert = page.getByRole("alert");
  await expect(alert).toContainText(
    /preço ou a disponibilidade de um item do carrinho mudou/i,
  );

  const confirm = page.getByRole("button", {
    name: "Confirmar pagamento",
  });

  await expect(confirm).toBeDisabled();
  expect(await countStoredOrders(page)).toBe(0);

  const review = page.getByRole("button", {
    name: "Revalidar e revisar compra",
  });

  await expect(review).toBeEnabled();
  await review.click();

  await expect(confirm).toBeEnabled();

  await confirm.click();

  await expectConfirmedReceipt(page);
  expect(await countStoredOrders(page)).toBe(1);
});

test("06 - redução de estoque exige nova revisão antes de pagar", async ({
  page,
}) => {
  await addFirstNft(page);
  await loginFromCart(page);
  await preparePayment(page);

  await page.evaluate(() => {
    const mocks = (window as Window & { mocks?: MockControls }).mocks;
    if (!mocks) throw new Error("MSW indisponível");

    mocks.updateNftEdition({
      nftId: "nft-01",
      editionId: "nft-01-standard",
      availableQuantity: 4,
    });
  });

  const alert = page.getByRole("alert");

  await expect(alert).toContainText(
    /preço ou a disponibilidade de um item do carrinho mudou/i,
  );

  const confirm = page.getByRole("button", {
    name: "Confirmar pagamento",
  });

  await expect(confirm).toBeDisabled();
  expect(await countStoredOrders(page)).toBe(0);

  const review = page.getByRole("button", {
    name: "Revalidar e revisar compra",
  });

  await expect(review).toBeEnabled();
  await review.click();

  await expect(confirm).toBeEnabled();
  await confirm.click();

  await expectConfirmedReceipt(page);
  expect(await countStoredOrders(page)).toBe(1);
});

test("07 - estoque esgotado impede nova cotação e pagamento", async ({
  page,
}) => {
  await addFirstNft(page);
  await loginFromCart(page);
  await preparePayment(page);

  await page.evaluate(() => {
    const mocks = (window as Window & { mocks?: MockControls }).mocks;
    if (!mocks) throw new Error("MSW indisponível");

    mocks.updateNftEdition({
      nftId: "nft-01",
      editionId: "nft-01-standard",
      availableQuantity: 0,
    });
  });

  const quote = page.getByRole("complementary", {
    name: "Revisão do pagamento",
  });

  await expect(quote).toContainText(/não tem estoque suficiente/i);

  const confirm = page.getByRole("button", {
    name: "Confirmar pagamento",
  });

  await expect(confirm).toBeDisabled();

  const review = page.getByRole("button", {
    name: "Revalidar e revisar compra",
  });

  await expect(review).toBeDisabled();

  expect(await countStoredOrders(page)).toBe(0);

  const retry = quote.getByRole("button", {
    name: "Tentar novamente",
  });

  await expect(retry).toBeEnabled();
  await retry.click();

  await expect(quote).toContainText(/não tem estoque suficiente/i);

  await expect(review).toBeDisabled();
  await expect(confirm).toBeDisabled();

  expect(await countStoredOrders(page)).toBe(0);
});

test("08 - reconexão recupera atualização NFT perdida durante a desconexão", async ({
  page,
}) => {
  await addFirstNft(page);
  await loginFromCart(page);
  await preparePayment(page);

  const disconnected = page.waitForEvent("console", {
    predicate: (message) =>
      message.text().includes("[realtime] Socket.IO desconectado:"),
    timeout: 15_000,
  });

  const reconnected = page.waitForEvent("console", {
    predicate: (message) =>
      message.text().includes("[realtime] Socket.IO conectado:"),
    timeout: 20_000,
  });

  const disconnectedClients = await page.evaluate(() => {
    const mocks = (window as Window & { mocks?: MockControls }).mocks;

    if (!mocks) throw new Error("MSW indisponível");

    return mocks.disconnectRealtimeClients();
  });

  expect(disconnectedClients).toBeGreaterThan(0);

  const eventId = await page.evaluate(() => {
    const mocks = (window as Window & { mocks?: MockControls }).mocks;

    if (!mocks) throw new Error("MSW indisponível");

    const event = mocks.updateNftEdition({
      nftId: "nft-01",
      editionId: "nft-01-standard",
      priceEth: "1.65",
    });

    return event.eventId;
  });

  await disconnected;
  await reconnected;

  const quote = page.getByRole("complementary", {
    name: "Revisão do pagamento",
  });

  await expect(quote).toContainText("1.65 ETH");

  const alert = page.getByRole("alert");

  await expect(alert).toContainText(
    /preço ou a disponibilidade de um item do carrinho mudou/i,
  );

  const confirm = page.getByRole("button", {
    name: "Confirmar pagamento",
  });

  await expect(confirm).toBeDisabled();

  expect(await countStoredOrders(page)).toBe(0);

  // Reproduz o evento perdido para verificar que a repetição
  // não provoca regressão na versão já recuperada.
  await page.evaluate((id) => {
    const mocks = (window as Window & { mocks?: MockControls }).mocks;

    if (!mocks) throw new Error("MSW indisponível");

    mocks.replayNftEvent(id);
  }, eventId);

  await expect(quote).toContainText("1.65 ETH");
  await expect(confirm).toBeDisabled();

  const review = page.getByRole("button", {
    name: "Revalidar e revisar compra",
  });

  await expect(review).toBeEnabled();
  await review.click();

  await expect(confirm).toBeEnabled();
  await confirm.click();

  await expectConfirmedReceipt(page);

  expect(await countStoredOrders(page)).toBe(1);
});

test("09 - pedido confirmado não regride após evento realtime pendente", async ({
  page,
}) => {
  await addFirstNft(page);
  await loginFromCart(page);
  await preparePayment(page);

  await page.getByRole("button", { name: "Confirmar pagamento" }).click();

  await expectConfirmedReceipt(page);

  const orderId = new URL(page.url()).pathname.split("/")[2];

  if (!orderId) {
    throw new Error("ID do pedido não encontrado na URL");
  }

  const storedOrder = await getStoredOrder(page, orderId);

  expect(storedOrder.status).toBe("confirmed");

  const ignoredEvent = page.waitForEvent("console", {
    predicate: (message) =>
      message
        .text()
        .includes(
          "[realtime] Evento de pedido ignorado: pedido já está em estado final:",
        ),
    timeout: 10_000,
  });

  const event = await page.evaluate(
    ({ orderId, version }) => {
      const mocks = (window as Window & { mocks?: MockControls }).mocks;

      if (!mocks) throw new Error("MSW indisponível");

      return mocks.emitOrderUpdate({
        orderId,
        status: "pending",
        version,
      });
    },
    {
      orderId,
      version: storedOrder.version + 1,
    },
  );

  await ignoredEvent;

  expect(event.eventId).toBeTruthy();

  await expect(
    page.getByRole("heading", { name: "Compra confirmada!" }),
  ).toBeVisible();

  await expect(page.getByText("Confirmado", { exact: true })).toBeVisible();

  const ignoredReplay = page.waitForEvent("console", {
    predicate: (message) =>
      message
        .text()
        .includes(
          "[realtime] Evento de pedido ignorado: pedido já está em estado final:",
        ),
    timeout: 10_000,
  });

  await page.evaluate((eventId) => {
    const mocks = (window as Window & { mocks?: MockControls }).mocks;

    if (!mocks) throw new Error("MSW indisponível");

    mocks.replayOrderEvent(eventId);
  }, event.eventId);

  await ignoredReplay;

  await expect(
    page.getByRole("heading", { name: "Compra confirmada!" }),
  ).toBeVisible();

  await expect(page.getByText("Confirmado", { exact: true })).toBeVisible();

  const finalOrder = await getStoredOrder(page, orderId);

  expect(finalOrder.status).toBe("confirmed");

  expect(finalOrder.version).toBe(storedOrder.version);
});

test("10 - pedido recusado não regride após evento realtime pendente", async ({
  page,
}) => {
  await addFirstNft(page);
  await loginFromCart(page);
  await preparePayment(page);
  await setScenario(page, "payment-refused");

  const confirm = page.getByRole("button", {
    name: "Confirmar pagamento",
  });

  await expect(confirm).toBeEnabled();
  await confirm.click();

  await expect(page.getByRole("alert")).toContainText(
    /Pagamento recusado pela rede/i,
  );

  const orderId = await getStoredOrderIdByStatus(page, "rejected");

  const storedOrder = await getStoredOrder(page, orderId);

  expect(storedOrder.status).toBe("rejected");

  await page.goto(`/orders/${orderId}/confirmation`);

  await expect(
    page.getByRole("heading", { name: "Pagamento recusado" }),
  ).toBeVisible();

  const ignoredEvent = page.waitForEvent("console", {
    predicate: (message) =>
      message
        .text()
        .includes(
          "[realtime] Evento de pedido ignorado: pedido já está em estado final:",
        ),
    timeout: 10_000,
  });

  const event = await page.evaluate(
    ({ orderId, version }) => {
      const mocks = (window as Window & { mocks?: MockControls }).mocks;

      if (!mocks) throw new Error("MSW indisponível");

      return mocks.emitOrderUpdate({
        orderId,
        status: "pending",
        version,
      });
    },
    {
      orderId,
      version: storedOrder.version + 1,
    },
  );

  await ignoredEvent;

  expect(event.eventId).toBeTruthy();

  await expect(
    page.getByRole("heading", { name: "Pagamento recusado" }),
  ).toBeVisible();

  const ignoredReplay = page.waitForEvent("console", {
    predicate: (message) =>
      message
        .text()
        .includes(
          "[realtime] Evento de pedido ignorado: pedido já está em estado final:",
        ),
    timeout: 10_000,
  });

  await page.evaluate((eventId) => {
    const mocks = (window as Window & { mocks?: MockControls }).mocks;

    if (!mocks) throw new Error("MSW indisponível");

    mocks.replayOrderEvent(eventId);
  }, event.eventId);

  await ignoredReplay;

  await expect(
    page.getByRole("heading", { name: "Pagamento recusado" }),
  ).toBeVisible();

  const finalOrder = await getStoredOrder(page, orderId);

  expect(finalOrder.status).toBe("rejected");

  expect(finalOrder.version).toBe(storedOrder.version);
});

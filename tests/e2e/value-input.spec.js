import { test, expect } from '@playwright/test'

const API = 'http://localhost:8080/api/v1'
const control = (page, label) => page.locator(`.value-input[aria-label="${label}"]`)

async function openRecipe(page) {
  await page.goto('/#/recipe/edit')
  await expect(page.getByTestId('recipe-doseIn')).toHaveAttribute('aria-valuenow', '18')
}

async function edit(input) {
  await input.locator('.value-input__display').click()
  const text = input.getByRole('textbox')
  await expect(text).toBeFocused()
  return text
}

async function workflow(request) {
  return (await request.get(`${API}/workflow`)).json()
}

test.describe('ValueInput tap-to-type', () => {
  test.beforeEach(async ({ request }) => {
    await request.put(`${API}/machine/state/idle`)
    await request.post(`${API}/store/decenza-js/combos`, {
      data: { workflowCombos: [], selectedWorkflowCombo: -1 },
    })
    await request.put(`${API}/workflow`, {
      data: {
        profile: { id: 'profile-test1234567890abcdef', title: 'Classic Blooming' },
        context: {
          targetDoseWeight: 18, targetYield: 36,
          grinderId: null, grinderSetting: '15', beanBatchId: null,
        },
      },
    })
  })

  test('tap selects the number; partial typing never reaches the workflow', async ({ page, request }) => {
    await openRecipe(page)
    const input = page.getByTestId('recipe-doseIn')
    const text = await edit(input)
    await expect(text).toHaveAttribute('inputmode', 'decimal')
    await expect(text).toHaveAttribute('enterkeyhint', 'done')
    expect(await text.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd))).toBe('18')

    const writes = []
    page.on('request', req => {
      if (req.method() === 'PUT' && req.url().endsWith('/api/v1/workflow')) writes.push(req.postDataJSON())
    })
    await text.fill('1')
    // Observe longer than the live-apply debounce: an unfinished draft must send nothing.
    await page.waitForTimeout(450)
    expect(writes).toEqual([])
    expect((await workflow(request)).context.targetDoseWeight).toBe(18)

    await text.fill('18.5')
    await text.press('Enter')
    await expect(input).toHaveAttribute('aria-valuenow', '18.5')
    await expect(input).toBeFocused()
    await expect(control(page, 'Dose Out')).toHaveAttribute('aria-valuenow', '37')
    await expect.poll(async () => (await workflow(request)).context.targetDoseWeight).toBe(18.5)
    expect(writes.every(w => w.context.targetDoseWeight === 18.5)).toBe(true)
  })

  test('Tab commits, moves forward, and preserves linked output/ratio behavior', async ({ page, request }) => {
    await openRecipe(page)
    const input = page.getByTestId('recipe-doseIn')
    const text = await edit(input)
    await text.fill('20')
    await text.press('Tab')
    await expect(input).toHaveAttribute('aria-valuenow', '20')
    await expect(control(page, 'Dose Out')).toBeFocused()
    await expect(control(page, 'Dose Out')).toHaveAttribute('aria-valuenow', '40')

    const outputText = await edit(control(page, 'Dose Out'))
    await outputText.fill('50')
    await page.locator('.recipe-editor__section-title').first().click()
    await expect(control(page, 'Ratio (1:X)')).toHaveAttribute('aria-valuenow', '2.5')
    await expect.poll(async () => (await workflow(request)).context.targetYield).toBe(50)

    const ratioText = await edit(control(page, 'Ratio (1:X)'))
    await ratioText.fill('3')
    await ratioText.press('Enter')
    await expect(control(page, 'Dose Out')).toHaveAttribute('aria-valuenow', '60')
    await expect.poll(async () => (await workflow(request)).context.targetYield).toBe(60)
  })

  test('Escape cancels; invalid text cannot commit and reverts on blur', async ({ page, request }) => {
    await openRecipe(page)
    const input = page.getByTestId('recipe-doseIn')
    let text = await edit(input)
    await text.fill('22')
    await text.press('Escape')
    await expect(input).toHaveAttribute('aria-valuenow', '18')
    await expect(input).toBeFocused()

    text = await edit(input)
    for (const invalid of ['', '.', 'abc', '18g', '1.2.3', '1,234.5', '1e2', 'Infinity', '-1', '101']) {
      await text.fill(invalid)
      await text.press('Enter')
      await expect(text).toHaveAttribute('aria-invalid', 'true')
      await expect(text).toBeFocused()
      expect((await workflow(request)).context.targetDoseWeight).toBe(18)
    }
    await text.press('Tab')
    await expect(input).toHaveAttribute('aria-valuenow', '18')
    await expect(control(page, 'Dose Out')).toBeFocused()
  })

  test('accepts decimal comma, rounds to the step, and accepts both range boundaries', async ({ page }) => {
    await openRecipe(page)
    const input = page.getByTestId('recipe-doseIn')
    for (const [draft, value] of [['18,56', '18.6'], ['0', '0'], ['100', '100']]) {
      const text = await edit(input)
      await text.fill(draft)
      await text.press('Enter')
      await expect(input).toHaveAttribute('aria-valuenow', value)
    }
  })

  test('physical keyboard entry preserves caret keys, selection, and machine shortcut isolation', async ({ page, request }) => {
    await openRecipe(page)
    const input = page.getByTestId('recipe-doseIn')
    await input.focus()
    await input.press('Enter')
    let text = input.getByRole('textbox')
    await expect(text).toBeFocused()
    await text.fill('18.5')
    await text.press('Home')
    await text.press('ArrowRight')
    expect(await text.evaluate(el => el.selectionStart)).toBe(1)
    await text.press('End')
    // Use the platform's text-end chord; do not replace native caret handling.
    await text.press(process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End')
    expect(await text.evaluate(el => el.selectionStart)).toBe(4)
    await text.press('ControlOrMeta+A')
    expect(await text.evaluate(el => el.selectionEnd - el.selectionStart)).toBe(4)
    await text.press('Escape')

    await input.press('4')
    text = input.getByRole('textbox')
    await text.press('0')
    await expect(text).toHaveValue('40')
    await text.press('Enter')
    await expect(input).toHaveAttribute('aria-valuenow', '40')
    await expect(page).toHaveURL(/#\/recipe\/edit$/)
    expect((await (await request.get(`${API}/machine/state`)).json()).state).toBe('idle')
  })

  test('keyboard visual-viewport resize keeps the focused editor visible and removes its listener', async ({ page }) => {
    await openRecipe(page)
    const input = page.getByTestId('recipe-doseIn')
    const text = await edit(input)
    await text.evaluate(el => {
      const viewport = window.visualViewport
      const originalScroll = el.scrollIntoView.bind(el)
      window.__editorScrolls = []
      el.scrollIntoView = options => {
        window.__editorScrolls.push(options)
        originalScroll(options)
      }
      // Android's IME shrinks visualViewport without resizing the layout viewport.
      Object.defineProperty(viewport, 'height', { configurable: true, value: 95 })
      viewport.dispatchEvent(new Event('resize'))
    })
    await expect.poll(() => page.evaluate(() => window.__editorScrolls.length)).toBe(1)
    expect(await page.evaluate(() => window.__editorScrolls[0].block)).toBe('center')
    await page.evaluate(() => {
      Object.defineProperty(window.visualViewport, 'offsetTop', { configurable: true, value: 120 })
      window.visualViewport.dispatchEvent(new Event('scroll'))
    })
    await expect.poll(() => page.evaluate(() => window.__editorScrolls.length)).toBe(2)
    await page.evaluate(() => {
      const top = document.querySelector('.value-input__text').getBoundingClientRect().top - 10
      Object.defineProperty(window.visualViewport, 'offsetTop', { configurable: true, value: top })
      window.visualViewport.dispatchEvent(new Event('scroll'))
    })
    expect(await page.evaluate(() => window.__editorScrolls.length)).toBe(2)
    await text.press('Escape')
    await page.evaluate(() => {
      window.visualViewport.dispatchEvent(new Event('resize'))
      window.visualViewport.dispatchEvent(new Event('scroll'))
    })
    expect(await page.evaluate(() => window.__editorScrolls.length)).toBe(2)
    await expect(input).toHaveAttribute('aria-valuenow', '18')
  })

  test('IME Enter does not commit an unfinished composition', async ({ page }) => {
    await openRecipe(page)
    const input = page.getByTestId('recipe-doseIn')
    const text = await edit(input)
    await text.fill('19')
    await text.dispatchEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true })
    await expect(text).toBeFocused()
    await text.press('Escape')
    await expect(input).toHaveAttribute('aria-valuenow', '18')
  })

  test('drag, canceled pointers, +/- and keyboard stepping do not open an editor', async ({ page }) => {
    await openRecipe(page)
    const input = page.getByTestId('recipe-doseIn')
    const display = input.locator('.value-input__display')
    const box = await display.boundingBox()
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 40, y, { steps: 8 })
    await page.mouse.up()
    await expect(input).toHaveAttribute('aria-valuenow', '18.2')
    await expect(input.getByRole('textbox')).toHaveCount(0)

    await display.evaluate(el => el.addEventListener('pointerdown', e => {
      el.dataset.pointerId = String(e.pointerId)
    }, { once: true }))
    await page.mouse.move(x, y)
    await page.mouse.down()
    await display.dispatchEvent('pointercancel', { pointerId: Number(await display.getAttribute('data-pointer-id')) })
    await page.mouse.up()
    await expect(input.getByRole('textbox')).toHaveCount(0)
    await input.getByRole('button', { name: 'Increase value' }).click()
    await input.getByRole('button', { name: 'Decrease value' }).click()
    const text = await edit(input)
    await expect(text).toHaveValue('18.2')
    await text.press('Escape')
    await input.focus()
    await input.press('ArrowUp')
    await input.press('PageDown')
    await expect(input).toHaveAttribute('aria-valuenow', /17\.3/)
    await input.press('Home')
    await expect(input).toHaveAttribute('aria-valuenow', '0')
    await input.press('End')
    await expect(input).toHaveAttribute('aria-valuenow', '100')
    await expect(input.getByRole('textbox')).toHaveCount(0)
  })

  test('press-and-hold still repeats and stops on release', async ({ page }) => {
    await openRecipe(page)
    const input = page.getByTestId('recipe-doseIn')
    const button = input.getByRole('button', { name: 'Increase value' })
    await button.hover()
    await page.mouse.down()
    await expect.poll(async () => Number(await input.getAttribute('aria-valuenow'))).toBeGreaterThan(18.1)
    await page.mouse.up()
    const released = await input.getAttribute('aria-valuenow')
    await page.waitForTimeout(200)
    await expect(input).toHaveAttribute('aria-valuenow', released)
    await expect(input.getByRole('textbox')).toHaveCount(0)
  })

  test('touch tap edits the home widget at tablet size', async ({ browser, request }, testInfo) => {
    await request.post(`${API}/store/decenza-js/layout`, {
      data: { version: 2, zones: {
        topLeft: { widgets: [] }, topRight: { widgets: [] },
        centerLeft: { widgets: ['comboEditor'] }, centerRight: { widgets: [] },
        bottomLeft: { widgets: ['navButtons'] }, bottomRight: { widgets: [] },
      } },
    })
    await request.post(`${API}/store/decenza-js/comboEditor`, {
      data: { comboEditorTools: { coffee: false, grind: false, dose: true, temperature: false, grinderRpm: false, basket: false } },
    })
    const context = await browser.newContext({ baseURL: 'http://localhost:8080', viewport: { width: 1024, height: 600 }, hasTouch: true })
    try {
      const page = await context.newPage()
      await page.goto('/')
      const input = page.getByTestId('combo-doseIn').locator('.value-input')
      await expect(input).toHaveAttribute('aria-valuenow', '18')
      await input.locator('.value-input__display').tap()
      const text = input.getByRole('textbox')
      await expect(text).toBeFocused()
      await text.fill('19.5')
      await page.screenshot({ path: testInfo.outputPath('touch-entry.png') })
      await text.press('Enter')
      await expect(input).toHaveAttribute('aria-valuenow', '19.5')
      await expect(page.getByTestId('combo-doseOut').locator('.value-input')).toHaveAttribute('aria-valuenow', '39')
      await expect.poll(async () => (await workflow(request)).context.targetDoseWeight).toBe(19.5)
    } finally {
      await context.close()
    }
  })

  test('numeric grinder entry honors the catalog step grid', async ({ page, request }) => {
    const response = await request.post(`${API}/grinders`, {
      data: { model: 'Quarter-step test grinder', settingType: 'numeric', settingSmallStep: 0.25, settingMax: 100 },
    })
    const grinder = await response.json()
    try {
      await request.put(`${API}/workflow`, { data: { context: { grinderId: grinder.id, grinderSetting: '15' } } })
      await openRecipe(page)
      const input = control(page, 'Grind setting')
      await expect(input).toHaveAttribute('aria-valuenow', '15')
      const text = await edit(input)
      await text.fill('15.62')
      await text.press('Enter')
      await expect(input).toHaveAttribute('aria-valuenow', '15.5')
      await expect.poll(async () => (await workflow(request)).context.grinderSetting).toBe('15.5')
    } finally {
      await request.delete(`${API}/grinders/${grinder.id}`)
    }
  })

  test('opening an authored out-of-range profile value does not clamp it', async ({ page, request }) => {
    const response = await request.post(`${API}/profiles`, {
      data: {
        profile: {
          version: '2', title: 'Out-of-range entry test', author: 'Test',
          tank_temperature: 0, target_volume_count_start: 0,
          steps: [{ name: 'Long frame', pump: 'pressure', pressure: 6, temperature: 93, seconds: 130, transition: 'fast', sensor: 'coffee' }],
        },
      },
    })
    expect(response.ok()).toBe(true)
    const record = await response.json()
    try {
      await page.goto(`/#/advanced-editor/${encodeURIComponent(record.id)}`)
      const input = control(page, 'Frame duration')
      await expect(input).toHaveAttribute('aria-valuenow', '130')
      const text = await edit(input)
      await text.press('Enter')
      await expect(input).toHaveAttribute('aria-valuenow', '130')
      await input.press('ArrowDown')
      await expect(input).toHaveAttribute('aria-valuenow', '129')
    } finally {
      await request.delete(`${API}/profiles/${encodeURIComponent(record.id)}`)
    }
  })
})

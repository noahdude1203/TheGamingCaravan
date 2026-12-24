const bookingForm = document.querySelector('[data-booking-form]');

if (bookingForm) {
    const dateInput = bookingForm.querySelector('#booking-date');
    const durationInput = bookingForm.querySelector('#booking-duration');
    const timeInput = bookingForm.querySelector('#booking-time');
    const calendarDays = bookingForm.querySelector('[data-calendar-days]');
    const calendarMonth = bookingForm.querySelector('[data-calendar-month]');
    const calendarMessage = bookingForm.querySelector('[data-calendar-message]');
    const previousButton = bookingForm.querySelector('[data-calendar-previous]');
    const nextButton = bookingForm.querySelector('[data-calendar-next]');
    const estimateOutput = bookingForm.querySelector('[data-estimate-output]');
    const foodRequested = bookingForm.querySelector('#food-requested');
    const foodDetails = bookingForm.querySelector('[data-food-details]');
    const earliestDate = bookingForm.dataset.earliestDate;
    let month = bookingForm.dataset.initialMonth;
    let slotsByDate = {};
    let availabilityRequest = 0;

    function monthDate(value) {
        const [year, monthNumber] = value.split('-').map(Number);
        return new Date(Date.UTC(year, monthNumber - 1, 1));
    }

    function monthKey(date) {
        return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
    }

    function dateKey(year, monthNumber, day) {
        return `${year}-${String(monthNumber).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }

    function formatTime(value) {
        const [hour, minute] = value.split(':').map(Number);
        const suffix = hour >= 12 ? 'PM' : 'AM';
        const displayHour = hour % 12 || 12;
        return `${displayHour}:${String(minute).padStart(2, '0')} ${suffix}`;
    }

    function updateTimeOptions(date) {
        const availableTimes = slotsByDate[date] || [];
        const previousValue = timeInput.value;
        timeInput.replaceChildren();
        const placeholder = document.createElement('option');
        placeholder.value = '';
        placeholder.textContent = availableTimes.length ? 'Choose a start time' : 'No start times available';
        timeInput.append(placeholder);
        availableTimes.forEach((time) => {
            const option = document.createElement('option');
            option.value = time;
            option.textContent = formatTime(time);
            timeInput.append(option);
        });
        timeInput.disabled = availableTimes.length === 0;
        timeInput.value = availableTimes.includes(previousValue) ? previousValue : '';
        if (date && availableTimes.length) {
            calendarMessage.textContent = `${availableTimes.length} start times available. Times shown in Pacific Time.`;
        } else if (date) {
            calendarMessage.textContent = 'No start times are available on this date. Please choose another day.';
        }
    }

    function renderCalendar() {
        const [year, monthNumber] = month.split('-').map(Number);
        const firstWeekday = (monthDate(month).getUTCDay() + 6) % 7;
        const daysInMonth = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
        const formatter = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
        calendarMonth.textContent = formatter.format(monthDate(month));
        calendarDays.replaceChildren();

        for (let offset = 0; offset < firstWeekday; offset += 1) {
            const emptyCell = document.createElement('span');
            emptyCell.className = 'calendar-empty';
            emptyCell.setAttribute('aria-hidden', 'true');
            calendarDays.append(emptyCell);
        }

        for (let day = 1; day <= daysInMonth; day += 1) {
            const date = dateKey(year, monthNumber, day);
            const times = slotsByDate[date] || [];
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'calendar-day';
            button.textContent = String(day);
            button.disabled = !times.length;
            button.classList.toggle('calendar-day-available', times.length > 0);
            button.classList.toggle('calendar-day-selected', dateInput.value === date);
            button.setAttribute('aria-label', `${date}${times.length ? `, ${times.length} available start times` : ', unavailable'}`);
            if (times.length) {
                button.addEventListener('click', () => selectDate(date));
            }
            calendarDays.append(button);
        }

        previousButton.disabled = month <= earliestDate.slice(0, 7);
    }

    function selectDate(date) {
        dateInput.value = date;
        updateTimeOptions(date);
        renderCalendar();
    }

    async function loadAvailability() {
        const requestId = ++availabilityRequest;
        if (dateInput.value && !dateInput.value.startsWith(month)) {
            dateInput.value = '';
        }
        slotsByDate = {};
        renderCalendar();
        updateTimeOptions('');
        calendarMessage.textContent = 'Loading available dates…';
        calendarDays.setAttribute('aria-busy', 'true');
        timeInput.disabled = true;
        try {
            const response = await fetch(`/booking/availability?month=${encodeURIComponent(month)}&duration=${encodeURIComponent(durationInput.value)}`, {
                headers: { Accept: 'application/json' }
            });
            const result = await response.json();
            if (!response.ok) {
                throw new Error(result.error || 'Availability could not be loaded.');
            }
            if (requestId !== availabilityRequest) {
                return;
            }
            slotsByDate = result.slotsByDate;
            renderCalendar();
            if (dateInput.value && dateInput.value.startsWith(month)) {
                updateTimeOptions(dateInput.value);
            } else {
                updateTimeOptions('');
                calendarMessage.textContent = 'Choose an available date to see start times.';
            }
        } catch (error) {
            if (requestId !== availabilityRequest) {
                return;
            }
            slotsByDate = {};
            renderCalendar();
            updateTimeOptions('');
            calendarMessage.textContent = 'Availability could not be loaded. Refresh the page or contact us.';
        } finally {
            if (requestId === availabilityRequest) {
                calendarDays.removeAttribute('aria-busy');
            }
        }
    }

    function updateEstimate() {
        const guests = Number(bookingForm.querySelector('#guest-count').value);
        const duration = Number(durationInput.value);
        if (!Number.isInteger(guests) || guests < 1 || !Number.isInteger(duration)) {
            estimateOutput.textContent = 'Enter your guest count and event length to see an estimate.';
            return;
        }
        const eventBase = guests <= 20 ? 500 : 100 + 20 * guests;
        const additionalHour = 100 + Math.max(0, guests - 20) * 5;
        const eventTotal = eventBase + (duration - 3) * additionalHour;
        const foodLow = foodRequested.checked ? guests * 15 : 0;
        const foodHigh = foodRequested.checked ? guests * 30 : 0;
        const formatter = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
        const low = formatter.format(eventTotal + foodLow);
        const high = formatter.format(eventTotal + foodHigh);
        estimateOutput.textContent = foodRequested.checked
            ? `Estimated total: ${low}–${high}`
            : `Estimated event cost: ${low}`;
    }

    function updatePreferencePanels() {
        const selected = bookingForm.querySelector('[data-game-preference]:checked');
        const preference = selected ? selected.value : '';
        bookingForm.querySelectorAll('[data-game-panel]').forEach((panel) => {
            panel.hidden = panel.dataset.gamePanel !== preference;
        });
    }

    previousButton.addEventListener('click', () => {
        const date = monthDate(month);
        date.setUTCMonth(date.getUTCMonth() - 1);
        month = monthKey(date);
        loadAvailability();
    });

    nextButton.addEventListener('click', () => {
        const date = monthDate(month);
        date.setUTCMonth(date.getUTCMonth() + 1);
        month = monthKey(date);
        loadAvailability();
    });

    dateInput.addEventListener('change', () => {
        if (!dateInput.value) {
            updateTimeOptions('');
            return;
        }
        if (!dateInput.value.startsWith(month)) {
            month = dateInput.value.slice(0, 7);
            loadAvailability();
        } else {
            updateTimeOptions(dateInput.value);
            renderCalendar();
        }
    });

    durationInput.addEventListener('change', () => {
        loadAvailability();
        updateEstimate();
    });
    bookingForm.querySelector('#guest-count').addEventListener('input', updateEstimate);
    foodRequested.addEventListener('change', () => {
        foodDetails.hidden = !foodRequested.checked;
        bookingForm.querySelector('#food-details').required = foodRequested.checked;
        updateEstimate();
    });
    bookingForm.querySelectorAll('[data-game-preference]').forEach((input) => {
        input.addEventListener('change', updatePreferencePanels);
    });
    bookingForm.addEventListener('submit', (event) => {
        if (!timeInput.value || !(slotsByDate[dateInput.value] || []).includes(timeInput.value)) {
            event.preventDefault();
            calendarMessage.textContent = 'Choose an available date and start time before sending your request.';
            dateInput.focus();
        }
    });

    updatePreferencePanels();
    updateEstimate();
    renderCalendar();
    loadAvailability();
}

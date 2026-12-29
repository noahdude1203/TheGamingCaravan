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
    let shortNoticeEndDate = '';
    let slotsByDate = {};
    let availabilityRequest = 0;

    const gameSelect = bookingForm.querySelector('[data-game-select]');
    const gameSelectButton = bookingForm.querySelector('[data-game-select-button]');
    const gameMenu = bookingForm.querySelector('[data-game-menu]');
    const gameSelectLabel = bookingForm.querySelector('[data-game-select-label]');
    const gamePreferenceValue = bookingForm.querySelector('[data-game-preference-value]');
    const genreSelect = bookingForm.querySelector('[data-genre-select]');
    const genreSelectButton = bookingForm.querySelector('[data-genre-select-button]');
    const genreMenu = bookingForm.querySelector('[data-genre-menu]');
    const genreSelectLabel = bookingForm.querySelector('[data-genre-select-label]');
    const gameTooltip = bookingForm.querySelector('[data-game-tooltip]');
    let gameTooltipTimer = null;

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
            const shortNotice = times.length > 0 && date <= shortNoticeEndDate;
            button.classList.toggle('calendar-day-short-notice', shortNotice);
            button.classList.toggle('calendar-day-selected', dateInput.value === date);
            button.setAttribute('aria-label', `${date}${times.length ? `, ${times.length} available start times${shortNotice ? ', short-notice rate applies' : ''}` : ', unavailable'}`);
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
        updateEstimate();
    }

    async function loadAvailability() {
        const requestId = ++availabilityRequest;
        if (dateInput.value && !dateInput.value.startsWith(month)) {
            dateInput.value = '';
        }
        shortNoticeEndDate = '';
        slotsByDate = {};
        updateEstimate();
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
            shortNoticeEndDate = result.shortNoticeEndDate;
            renderCalendar();
            updateEstimate();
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
            shortNoticeEndDate = '';
            slotsByDate = {};
            renderCalendar();
            updateEstimate();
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
        const shortNotice = Boolean(dateInput.value && shortNoticeEndDate && dateInput.value <= shortNoticeEndDate);
        const multiplier = shortNotice ? 1.5 : 1;
        const formatter = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 });
        const low = formatter.format((eventTotal + foodLow) * multiplier);
        const high = formatter.format((eventTotal + foodHigh) * multiplier);
        const estimate = foodRequested.checked ? `${low}–${high}` : low;
        estimateOutput.textContent = `Estimated total: ${estimate}${shortNotice ? ' (includes 1.5× short-notice pricing)' : ''}`;
    }

    function updateGameSelection() {
        if (!gameMenu || !gameSelectLabel || !gamePreferenceValue) return;
        const selectedGames = [...gameMenu.querySelectorAll('input[name="game_ids"]:checked')];
        const selectedGenres = genreMenu
            ? [...genreMenu.querySelectorAll('input[name="genres"]:checked')]
            : [];

        if (!selectedGames.length) {
            gameSelectLabel.textContent = 'No specific games selected';
        } else {
            const selectedTitles = selectedGames.map((input) => {
                const option = input.closest('[data-game-option]');
                return option ? option.querySelector('strong')?.textContent || input.value : input.value;
            });
            gameSelectLabel.textContent = selectedTitles.length <= 2
                ? selectedTitles.join(', ')
                : `${selectedTitles.length} games selected`;
        }

        if (!selectedGenres.length) {
            if (genreSelectLabel) genreSelectLabel.textContent = 'No genres selected';
        } else if (genreSelectLabel) {
            genreSelectLabel.textContent = selectedGenres.length <= 2
                ? selectedGenres.map((input) => input.value).join(', ')
                : `${selectedGenres.length} genres selected`;
        }

        if (selectedGames.length && selectedGenres.length) gamePreferenceValue.value = 'combined';
        else if (selectedGames.length) gamePreferenceValue.value = 'games';
        else if (selectedGenres.length) gamePreferenceValue.value = 'genres';
        else gamePreferenceValue.value = 'surprise';
    }

    function hideGameTooltip() {
        if (gameTooltipTimer) window.clearTimeout(gameTooltipTimer);
        gameTooltipTimer = null;
        if (gameTooltip) gameTooltip.hidden = true;
    }

    if (gameSelect && gameSelectButton && gameMenu) {
        gameSelectButton.addEventListener('click', () => {
            hideGameTooltip();
            const isOpen = !gameMenu.hidden;
            gameMenu.hidden = isOpen;
            gameSelectButton.setAttribute('aria-expanded', String(!isOpen));
        });

        gameMenu.addEventListener('change', updateGameSelection);

        gameMenu.querySelectorAll('[data-game-option]').forEach((option) => {
            const checkbox = option.querySelector('input[type="checkbox"]');

            option.addEventListener('mouseenter', () => {
                if (gameTooltipTimer) window.clearTimeout(gameTooltipTimer);
                gameTooltipTimer = window.setTimeout(() => {
                    if (!gameTooltip) return;
                    const title = option.querySelector('strong')?.textContent || '';
                    const playerCount = option.dataset.playerCount;
                    const playTime = option.dataset.playTime;
                    const description = option.dataset.description;
                    gameTooltip.replaceChildren();

                    const titleElement = document.createElement('strong');
                    titleElement.className = 'booking-game-tooltip-title';
                    titleElement.textContent = title;
                    gameTooltip.append(titleElement);

                    if (playerCount) {
                        const playerElement = document.createElement('span');
                        playerElement.textContent = playerCount;
                        gameTooltip.append(playerElement);
                    }
                    if (playTime) {
                        const timeElement = document.createElement('span');
                        timeElement.textContent = playTime;
                        gameTooltip.append(timeElement);
                    }
                    if (description) {
                        const descriptionElement = document.createElement('p');
                        descriptionElement.textContent = description;
                        gameTooltip.append(descriptionElement);
                    }

                    const rect = option.getBoundingClientRect();
                    const tooltipWidth = 300;
                    const left = rect.right + tooltipWidth + 12 <= window.innerWidth
                        ? rect.right + 8
                        : Math.max(8, rect.left - tooltipWidth - 8);
                    const top = Math.max(8, Math.min(rect.top, window.innerHeight - 150));
                    gameTooltip.style.left = `${left}px`;
                    gameTooltip.style.top = `${top}px`;
                    gameTooltip.hidden = false;
                }, 700);
            });

            option.addEventListener('mouseleave', hideGameTooltip);
            checkbox?.addEventListener('keydown', (event) => {
                if (event.key === 'Escape') {
                    hideGameTooltip();
                    gameMenu.hidden = true;
                    gameSelectButton.setAttribute('aria-expanded', 'false');
                    gameSelectButton.focus();
                }
            });
        });

        updateGameSelection();
    }

    if (genreSelect && genreSelectButton && genreMenu) {
        genreSelectButton.addEventListener('click', () => {
            const isOpen = !genreMenu.hidden;
            genreMenu.hidden = isOpen;
            genreSelectButton.setAttribute('aria-expanded', String(!isOpen));
        });

        genreMenu.addEventListener('change', updateGameSelection);

        updateGameSelection();
    }

    document.addEventListener('click', (event) => {
        if (gameSelect && !gameSelect.contains(event.target)) {
            hideGameTooltip();
            if (gameMenu) gameMenu.hidden = true;
            if (gameSelectButton) gameSelectButton.setAttribute('aria-expanded', 'false');
        }
        if (genreSelect && !genreSelect.contains(event.target)) {
            if (genreMenu) genreMenu.hidden = true;
            if (genreSelectButton) genreSelectButton.setAttribute('aria-expanded', 'false');
        }
    });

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
            updateEstimate();
            return;
        }
        if (!dateInput.value.startsWith(month)) {
            month = dateInput.value.slice(0, 7);
            loadAvailability();
        } else {
            updateTimeOptions(dateInput.value);
            renderCalendar();
        }
        updateEstimate();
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
    bookingForm.addEventListener('submit', (event) => {
        if (!timeInput.value || !(slotsByDate[dateInput.value] || []).includes(timeInput.value)) {
            event.preventDefault();
            calendarMessage.textContent = 'Choose an available date and start time before sending your request.';
            dateInput.focus();
        }
    });

    updateEstimate();
    renderCalendar();
    loadAvailability();
}

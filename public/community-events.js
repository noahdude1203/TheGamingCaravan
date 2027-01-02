document.querySelectorAll('[data-community-signup-form]').forEach((form) => {
    const attendeeList = form.querySelector('[data-attendee-list]');
    const attendeeTemplate = form.querySelector('[data-attendee-template]');
    const summary = form.querySelector('[data-signup-summary]');
    const addAttendeeButton = form.querySelector('[data-add-attendee]');
    const capacity = Number(form.dataset.capacity);
    const pricePerPerson = Number(form.dataset.pricePerPerson);
    const ageBandLabels = {
        under_13: 'Under 13',
        '13_to_17': '13–17',
        '18_plus': '18+'
    };
    const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

    function attendeeRows() {
        return [...attendeeList.querySelectorAll('[data-attendee-row]')];
    }

    function updateAttendeeRows() {
        const rows = attendeeRows();
        rows.forEach((row, index) => {
            const number = index + 1;
            const nameInput = row.querySelector('input[name="attendee_name"]');
            const ageSelect = row.querySelector('select[name="attendee_age_range"]');
            const removeButton = row.querySelector('[data-remove-attendee]');
            nameInput.id = `community-attendee-name-${form.dataset.eventId}-${number}`;
            ageSelect.id = `community-attendee-age-${form.dataset.eventId}-${number}`;
            nameInput.closest('label').htmlFor = nameInput.id;
            ageSelect.closest('label').htmlFor = ageSelect.id;
            removeButton.setAttribute('aria-label', `Remove person ${number}`);
            removeButton.hidden = rows.length === 1;
        });
        addAttendeeButton.disabled = rows.length >= capacity;
    }

    function updateSummary() {
        const rows = attendeeRows();
        const incomplete = rows.some((row) =>
            !row.querySelector('input[name="attendee_name"]').value.trim() ||
            !row.querySelector('select[name="attendee_age_range"]').value
        );
        if (rows.length > capacity) {
            summary.textContent = `Your group has ${rows.length} people, more than this event's capacity of ${capacity}.`;
        } else if (incomplete) {
            summary.textContent = 'Enter a name and choose an age range for each person to review your group total.';
        } else {
            const total = Math.round(pricePerPerson * 100) * rows.length / 100;
            const ageSummary = Object.entries(ageBandLabels)
                .map(([key, label]) => {
                    const count = rows.filter((row) =>
                        row.querySelector('select[name="attendee_age_range"]').value === key
                    ).length;
                    return count ? `${label}: ${count}` : null;
                })
                .filter(Boolean)
                .join(', ');
            summary.textContent = `Your group: ${rows.length} ${rows.length === 1 ? 'person' : 'people'} (${ageSummary}) · Admission: ${currency.format(pricePerPerson)} per person · Group total: ${currency.format(total)}.`;
        }
        updateAttendeeRows();
    }

    addAttendeeButton.addEventListener('click', () => {
        if (attendeeRows().length >= capacity) return;
        const row = attendeeTemplate.content.firstElementChild.cloneNode(true);
        attendeeList.appendChild(row);
        updateSummary();
        row.querySelector('input[name="attendee_name"]').focus();
    });

    attendeeList.addEventListener('click', (event) => {
        const removeButton = event.target.closest('[data-remove-attendee]');
        if (!removeButton || attendeeRows().length <= 1) return;
        const removedRow = removeButton.closest('[data-attendee-row]');
        const previousRow = removedRow.previousElementSibling;
        const nextRow = removedRow.nextElementSibling;
        removedRow.remove();
        updateSummary();
        const focusRow = nextRow || previousRow;
        focusRow.querySelector('input[name="attendee_name"]').focus();
    });

    attendeeList.addEventListener('input', updateSummary);
    attendeeList.addEventListener('change', updateSummary);
    form.addEventListener('submit', (event) => {
        const rows = attendeeRows();
        if (rows.length < 1 || rows.length > capacity) {
            event.preventDefault();
            summary.textContent = `Enter at least one attendee and no more than ${capacity} people.`;
            attendeeList.querySelector('input[name="attendee_name"]').focus();
        }
    });
    updateSummary();
});

document.querySelectorAll('[data-confirm-delete-event]').forEach((form) => {
    form.addEventListener('submit', (event) => {
        if (!window.confirm('Permanently delete this event and all sign-up records? Cancellation emails will be sent to active attendees and waitlisted contacts.')) {
            event.preventDefault();
        }
    });
});

document.querySelectorAll('[data-community-chat]').forEach((chat) => {
    const tablist = chat.querySelector('[data-chat-tabs]');
    const tabs = [...tablist.querySelectorAll('[data-chat-tab]')];
    const panels = [...chat.querySelectorAll('[data-chat-panel]')];

    function activateTab(selectedTab, moveFocus = false, revealTab = false) {
        tabs.forEach((tab) => {
            const isSelected = tab === selectedTab;
            tab.setAttribute('aria-selected', String(isSelected));
            tab.tabIndex = isSelected ? 0 : -1;
        });
        panels.forEach((panel) => {
            panel.hidden = panel.id !== selectedTab.dataset.chatTab;
        });
        if (revealTab) selectedTab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        if (moveFocus) selectedTab.focus();
        const activePanel = document.getElementById(selectedTab.dataset.chatTab);
        const activeScroll = activePanel && activePanel.querySelector('[data-chat-scroll]');
        if (activeScroll) activeScroll.scrollTop = activeScroll.scrollHeight;
    }

    tabs.forEach((tab) => {
        tab.addEventListener('click', () => activateTab(tab, false, true));
    });

    tablist.addEventListener('keydown', (event) => {
        const currentIndex = tabs.indexOf(event.target.closest('[data-chat-tab]'));
        if (currentIndex < 0) return;
        let nextIndex = currentIndex;
        if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
            nextIndex = (currentIndex + 1) % tabs.length;
        } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
            nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
        } else if (event.key === 'Home') {
            nextIndex = 0;
        } else if (event.key === 'End') {
            nextIndex = tabs.length - 1;
        } else {
            return;
        }
        event.preventDefault();
        activateTab(tabs[nextIndex], true, true);
    });

    const hashTarget = window.location.hash
        ? document.getElementById(window.location.hash.slice(1))
        : null;
    const hashTab = tabs.find((tab) => tab === hashTarget);
    const initialTab = hashTab || tabs.find((tab) => tab.getAttribute('aria-selected') === 'true');
    if (initialTab) activateTab(initialTab, false, Boolean(hashTab));
});

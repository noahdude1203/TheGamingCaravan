document.querySelectorAll('[data-game-card]').forEach((card) => {
    const editButton = card.querySelector('[data-edit-game]');
    const panel = card.querySelector('.game-edit-panel');
    const form = card.querySelector('[data-game-edit-form]');
    const cancelButton = card.querySelector('[data-cancel-game-edit]');

    editButton.addEventListener('click', () => {
        panel.hidden = false;
        editButton.hidden = true;
        editButton.setAttribute('aria-expanded', 'true');
        const firstField = form.querySelector('input:not([type="hidden"]), textarea, select');
        if (firstField) firstField.focus();
    });

    cancelButton.addEventListener('click', () => {
        form.reset();
        panel.hidden = true;
        editButton.hidden = false;
        editButton.setAttribute('aria-expanded', 'false');
        editButton.focus();
    });
});

document.querySelectorAll('[data-remove-game-form]').forEach((form) => {
    form.addEventListener('submit', (event) => {
        const title = form.dataset.gameTitle;
        if (!window.confirm(`Remove "${title}" from the game catalogue? Past booking history will be kept.`)) {
            event.preventDefault();
        }
    });
});

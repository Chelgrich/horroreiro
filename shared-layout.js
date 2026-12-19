(function () {
    function getSharedHeaderHtml() {
      const logoHtml = `
        <div class="page-logo">
          <a href="/" class="page-logo-link" aria-label="Хоррорейро">
            <picture class="site-wordmark">
              <source media="(max-width: 360px)" srcset="/icons/horroreiro-wordmark.svg#header-narrow" width="162" height="18">
              <source media="(max-width: 680px)" srcset="/icons/horroreiro-wordmark.svg#header-mobile" width="214" height="24">
              <source media="(max-width: 900px)" srcset="/icons/horroreiro-wordmark.svg#header-tablet" width="289" height="32">
              <img src="/icons/horroreiro-wordmark.svg" width="297" height="44" alt="">
            </picture>
          </a>
        </div>`;
      const shouldRenderAddMovieButton = document.body?.dataset.appPage === 'catalog';
  
      return `
        <header class="page-header">
          <div class="page-header-top">
            ${logoHtml}
  
            <div id="authControls" class="auth-controls auth-controls-pending">
              <div class="auth-actions">
                <div id="displayNameWrap" class="display-name-wrap auth-ui-block">
                  <span
                    id="displayNameButton"
                    class="display-name-button display-name-label"
                    title=""
                  >
                    <span id="displayNameText" class="display-name-text"></span>
                  </span>
                </div>
  
                <div class="auth-menu-wrap">
                  <button
                    id="openAuthModalButton"
                    type="button"
                    class="auth-icon-button"
                    aria-label="Вход или регистрация"
                    title="Вход или регистрация"
                    aria-haspopup="menu"
                    aria-expanded="false"
                  >
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M12 12c2.761 0 5-2.239 5-5S14.761 2 12 2 7 4.239 7 7s2.239 5 5 5Z"></path>
                      <path d="M4 21c0-3.866 3.582-7 8-7s8 3.134 8 7"></path>
                    </svg>
                    <span id="authNotificationBadge" class="auth-notification-badge" hidden></span>
                  </button>
  
                  <div id="authPopoverMenu" class="auth-popover-menu" role="menu" aria-label="Меню аккаунта">
                    <a
                      href="#"
                      class="auth-popover-item"
                      id="profileSummaryButton"
                      role="menuitem"
                      hidden
                    >
                      Мой профиль
                    </a>
                    <a
                      href="#"
                      class="auth-popover-item"
                      id="notificationsSummaryButton"
                      role="menuitem"
                      hidden
                    >
                      Уведомления
                      <span id="notificationsMenuBadge" class="auth-popover-item-badge" hidden></span>
                    </a>
                    <a
                      href="#"
                      class="auth-popover-item"
                      id="followingSummaryButton"
                      role="menuitem"
                      hidden
                    >
                      Отслеживания
                    </a>
                    <button
                      type="button"
                      class="auth-popover-item"
                      id="importLetterboxdRatingsButton"
                      role="menuitem"
                    >
                      Импорт оценок Letterboxd
                    </button>
                    <a
                      href="#"
                      class="auth-popover-item"
                      id="editorCenterSummaryButton"
                      data-admin-only-menu-item="true"
                      data-admin-mfa-entry="true"
                      role="menuitem"
                      hidden
                    >
                      Центр редактора
                    </a>
                    <a
                      href="#"
                      class="auth-popover-item"
                      id="directorsAdminSummaryButton"
                      data-admin-only-menu-item="true"
                      role="menuitem"
                      hidden
                    >
                      Режиссёры
                    </a>
                    <a
                      href="#"
                      class="auth-popover-item"
                      id="productionAdminSummaryButton"
                      data-admin-only-menu-item="true"
                      role="menuitem"
                      hidden
                    >
                      Производство
                    </a>
                    <a
                      href="#"
                      class="auth-popover-item"
                      id="distributorsAdminSummaryButton"
                      data-admin-only-menu-item="true"
                      role="menuitem"
                      hidden
                    >
                      Дистрибуция
                    </a>
                    <a
                      href="#"
                      class="auth-popover-item"
                      id="russianDistributorsAdminSummaryButton"
                      data-admin-only-menu-item="true"
                      role="menuitem"
                      hidden
                    >
                      Дистрибуция в России
                    </a>
                    <button
                      type="button"
                      class="auth-popover-item"
                      id="manualSimilarAuditButton"
                      data-admin-only-menu-item="true"
                      role="menuitem"
                      hidden
                    >
                      Аудит похожих
                    </button>
                    <button
                      type="button"
                      class="auth-popover-item"
                      id="completenessAuditButton"
                      data-admin-only-menu-item="true"
                      role="menuitem"
                      hidden
                    >
                      Аудит заполненности
                    </button>
                    <button
                      type="button"
                      class="auth-popover-item"
                      id="databaseExportButton"
                      data-admin-only-menu-item="true"
                      role="menuitem"
                      hidden
                    >
                      Экспорт базы
                    </button>
                    <button
                      type="button"
                      class="auth-popover-item"
                      id="notificationTestButton"
                      data-admin-only-menu-item="true"
                      role="menuitem"
                      hidden
                    >
                      Тест уведомлений
                    </button>
                    <input
                      type="file"
                      class="auth-popover-file-input"
                      id="letterboxdRatingsFileInput"
                      accept=".csv,text/csv"
                    >
                    <button
                      type="button"
                      class="auth-popover-item auth-popover-item-danger"
                      id="logoutMenuButton"
                      role="menuitem"
                    >
                      Выйти
                    </button>
                  </div>
                </div>
  
                ${
                  shouldRenderAddMovieButton
                    ? `
                      <div id="adminPanel" class="admin-panel auth-ui-block">
                        <button
                          id="openAddMovieButton"
                          type="button"
                          class="floating-add-movie-button"
                          aria-label="Добавить фильм"
                          title="Добавить фильм"
                        >
                          <svg viewBox="0 0 24 24" aria-hidden="true">
                            <path d="M12 5v14"></path>
                            <path d="M5 12h14"></path>
                          </svg>
                        </button>
                      </div>
                    `
                    : ''
                }
              </div>
            </div>
          </div>
        </header>
      `;
    }
  
    function mountSharedHeader() {
      const headerMount = document.getElementById('sharedHeaderMount');
  
      if (!headerMount) {
        return;
      }
  
      headerMount.innerHTML = getSharedHeaderHtml();
    }
  
    function getSharedAuthModalHtml() {
      return `
        <div id="authModal" class="modal ym-hide-content">
          <div class="modal-backdrop" id="authModalBackdrop"></div>
  
          <div class="modal-dialog auth-modal-dialog" role="dialog" aria-modal="true" aria-labelledby="authModalTitle">
            <div class="modal-header">
              <h2 id="authModalTitle">Вход и регистрация</h2>
              <button type="button" id="closeAuthModalButton" class="modal-close-button" aria-label="Закрыть"></button>
            </div>
  
            <form id="loginForm" method="post" class="login-form login-form-modal auth-form-shell is-visible ym-disable-submit">
              <input type="email" id="loginEmail" name="email" class="auth-mode-field is-visible" placeholder="Email" autocomplete="email">
              <input type="password" id="loginPassword" name="password" class="auth-mode-field is-visible" placeholder="Пароль" autocomplete="current-password">
              <input type="text" id="registerNickname" name="registerNickname" class="auth-conditional-field" placeholder="Никнейм" maxlength="24">
              <div id="registerNicknameHint" class="field-hint auth-conditional-field">
                Необязательно. Если оставить пустым, присвоится имя вида profile001.
              </div>
              <input type="password" id="loginPasswordConfirm" name="passwordConfirm" class="auth-conditional-field" placeholder="Повторите новый пароль" autocomplete="new-password">
              <button type="submit">Войти</button>
              <button type="button" id="registerButton" class="secondary-button secondary-button-compact auth-mode-button is-visible">
                Регистрация
              </button>
            </form>
  
            <div id="authFormLinks" class="auth-form-links auth-mode-block is-visible">
              <button type="button" id="forgotPasswordButton" class="auth-link-button">
                Забыли пароль?
              </button>
            </div>
  
            <div id="authToast" class="auth-toast auth-toast-inline is-hidden" aria-live="polite" aria-atomic="true">
              <p id="authMessage" class="auth-message"></p>
            </div>
          </div>
        </div>

        <div id="appToast" class="auth-toast app-toast is-hidden" aria-live="polite" aria-atomic="true">
          <p id="appToastMessage" class="auth-message"></p>
          <button type="button" id="appToastAcceptButton" class="app-toast-accept-button" hidden>
            Принято
          </button>
        </div>
      `;
    }
  
    function mountSharedAuthModal() {
        const authModalMount = document.getElementById('sharedAuthModalMount');
    
        if (!authModalMount) {
          return;
        }
    
        authModalMount.innerHTML = getSharedAuthModalHtml();
      }
  
      function getSharedDisplayNameModalHtml() {
        return `
          <div id="displayNameModal" class="modal profile-settings-modal">
            <div class="modal-backdrop" id="displayNameModalBackdrop"></div>
  
            <div class="modal-dialog profile-settings-modal-dialog" role="dialog" aria-modal="true" aria-labelledby="profileSettingsModalTitle">
              <div class="modal-header">
                <h2 id="profileSettingsModalTitle">Настройки профиля</h2>
                <button type="button" id="closeDisplayNameModalButton" class="modal-close-button" aria-label="Закрыть"></button>
              </div>

              <div class="profile-settings-stack">
                <section class="profile-settings-section" aria-labelledby="profileSettingsNameTitle">
                  <h3 id="profileSettingsNameTitle" class="profile-settings-section-title">Никнейм</h3>
                  <form id="displayNameForm" class="profile-settings-form display-name-form">
                    <label for="displayNameInput">Имя в профиле</label>
                    <div class="profile-settings-inline-actions">
                      <input type="text" id="displayNameInput" maxlength="24" autocomplete="off" spellcheck="false">
                      <button type="submit" id="saveDisplayNameButton">Сохранить</button>
                    </div>
                  </form>
                  <p id="displayNameMessage" class="display-name-message profile-settings-message"></p>
                </section>

                <section class="profile-settings-section" aria-labelledby="profileSettingsAvatarTitle">
                  <h3 id="profileSettingsAvatarTitle" class="profile-settings-section-title">Аватар</h3>
                  <div class="profile-settings-avatar-row">
                    <div class="profile-settings-avatar-preview" data-profile-avatar-media-slot="true"></div>
                    <div class="profile-settings-avatar-actions">
                      <label class="profile-settings-avatar-upload-button" aria-label="Загрузить аватар" title="Загрузить аватар">
                        <input
                          type="file"
                          class="user-page-avatar-upload-input"
                          data-user-page-avatar-input="true"
                          accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
                        >
                        Заменить аватар
                      </label>
                      <button
                        type="button"
                        class="profile-settings-avatar-delete-button"
                        data-user-page-avatar-delete="true"
                        aria-label="Удалить аватар"
                        title="Удалить аватар"
                        hidden
                      >
                        Удалить
                      </button>
                    </div>
                  </div>
                  <p class="user-page-avatar-status profile-settings-message" data-user-page-avatar-status="true" aria-live="polite" hidden></p>
                </section>

                <section class="profile-settings-section" aria-labelledby="profileSettingsPostersTitle">
                  <h3 id="profileSettingsPostersTitle" class="profile-settings-section-title">Постеры</h3>
                  <form id="profilePosterPreferenceForm" class="profile-settings-form profile-settings-poster-form">
                    <label class="profile-settings-checkbox-label" for="profileRussianPostersInput">
                      <input type="checkbox" id="profileRussianPostersInput">
                      <span>Русские постеры</span>
                    </label>
                    <p class="profile-settings-description">Если у фильма есть второй загруженный постер, он будет показываться основным.</p>
                    <div class="profile-settings-form-actions">
                      <button type="submit" id="saveProfilePosterPreferenceButton">Сохранить</button>
                    </div>
                  </form>
                  <p id="profilePosterPreferenceMessage" class="display-name-message profile-settings-message"></p>
                </section>

                <section class="profile-settings-section" aria-labelledby="profileSettingsPasswordTitle">
                  <h3 id="profileSettingsPasswordTitle" class="profile-settings-section-title">Пароль</h3>
                  <form id="profilePasswordForm" class="profile-settings-form profile-settings-password-form ym-hide-content ym-disable-submit">
                    <label for="profilePasswordCurrent">Старый пароль</label>
                    <input type="password" id="profilePasswordCurrent" autocomplete="current-password">
                    <label for="profilePasswordNew">Новый пароль</label>
                    <input type="password" id="profilePasswordNew" autocomplete="new-password">
                    <label for="profilePasswordConfirm">Повторите пароль</label>
                    <input type="password" id="profilePasswordConfirm" autocomplete="new-password">
                    <div class="profile-settings-form-actions">
                      <button type="submit" id="saveProfilePasswordButton">Обновить пароль</button>
                    </div>
                  </form>
                  <p id="profilePasswordMessage" class="display-name-message profile-settings-message"></p>
                </section>
              </div>
            </div>
          </div>
        `;
      }
  
      function mountSharedDisplayNameModal() {
        const displayNameModalMount = document.getElementById('sharedDisplayNameModalMount');
  
        if (!displayNameModalMount) {
          return;
        }
  
        displayNameModalMount.innerHTML = getSharedDisplayNameModalHtml();
      }

      function getSharedMovieModalHtml() {
        return `
          <div id="movieModal" class="modal">
            <div class="modal-backdrop" id="movieModalBackdrop"></div>

            <div class="modal-dialog" role="dialog" aria-modal="true" aria-labelledby="formTitle">
              <div class="modal-header">
                <h2 id="formTitle">Добавить фильм</h2>
                <button type="button" id="closeMovieModalButton" class="modal-close-button" aria-label="Закрыть"></button>
              </div>

              <form id="movieForm" class="movie-form" novalidate>
                <div class="movie-form-inline-group movie-form-inline-group-titles">
                  <div class="form-row">
                    <label for="title">Название:</label>
                    <input type="text" id="title" name="title" required>
                  </div>

                  <div class="form-row">
                    <label for="originalTitle">Оригинальное название:</label>
                    <input type="text" id="originalTitle" name="originalTitle">
                  </div>

                  <div class="form-row">
                    <label for="year">Год:</label>
                    <input type="number" id="year" name="year" min="1888" max="2100">
                  </div>
                </div>

                <div class="form-row">
                  <label for="searchAliases">Альтернативные названия:</label>
                  <textarea id="searchAliases" name="searchAliases" rows="4"></textarea>
                  <div class="field-hint">
                    Каждое название с новой строки. Используется только для поиска и не показывается в каталоге.
                  </div>
                </div>

                <div class="form-row">
                  <label for="synopsis">Синопсис:</label>
                  <textarea id="synopsis" name="synopsis" rows="6"></textarea>
                </div>

                <div class="movie-form-inline-group movie-form-inline-group-classification">
                  <div class="form-row">
                    <label for="tagsPerceived">Поджанры:</label>
                    <textarea id="tagsPerceived" name="tagsPerceived" rows="4"></textarea>
                    <div class="field-hint">
                      Без спойлеров. По одному поджанру с новой строки.
                    </div>
                  </div>

                  <div class="form-row">
                    <label for="movieFormats">Форматы:</label>
                    <textarea id="movieFormats" name="movieFormats" rows="2"></textarea>
                    <div class="field-hint">
                      По одному значению с новой строки.
                    </div>
                  </div>

                  <div class="form-row manual-similar-row">
                    <label for="manualSimilarMovieSelect">Похожие фильмы:</label>
                    <div class="manual-similar-picker">
                      <select id="manualSimilarMovieSelect" name="manualSimilarMovieSelect">
                        <option value="">Выбрать фильм</option>
                      </select>
                      <button
                        type="button"
                        id="addManualSimilarMovieButton"
                        class="secondary-button secondary-button-compact manual-similar-add-button"
                      >
                        Добавить
                      </button>
                    </div>
                    <div
                      id="manualSimilarMoviesList"
                      class="manual-similar-list"
                      aria-live="polite"
                    ></div>
                    <div class="field-hint">
                      Порядок в списке сохранится на странице фильма.
                    </div>
                  </div>
                </div>

                <div class="movie-form-inline-group movie-form-inline-group-release">
                  <div class="form-row">
                    <label for="releaseYear">Год релиза:</label>
                    <input type="number" id="releaseYear" name="releaseYear" min="1900" max="2100">
                  </div>

                  <div class="form-row">
                    <label for="releaseMonth">Месяц:</label>
                    <select id="releaseMonth" name="releaseMonth">
                      <option value="">Не выбран</option>
                      <option value="1">Январь</option>
                      <option value="2">Февраль</option>
                      <option value="3">Март</option>
                      <option value="4">Апрель</option>
                      <option value="5">Май</option>
                      <option value="6">Июнь</option>
                      <option value="7">Июль</option>
                      <option value="8">Август</option>
                      <option value="9">Сентябрь</option>
                      <option value="10">Октябрь</option>
                      <option value="11">Ноябрь</option>
                      <option value="12">Декабрь</option>
                    </select>
                  </div>

                  <div class="form-row">
                    <label for="sortOrder">Порядок внутри месяца:</label>
                    <input type="number" id="sortOrder" name="sortOrder" min="1" step="1">
                  </div>

                  <div class="form-row">
                    <label for="runtimeMinutes">Время:</label>
                    <input
                      type="number"
                      id="runtimeMinutes"
                      name="runtimeMinutes"
                      min="1"
                      max="999"
                      step="1"
                      placeholder="85"
                    >
                  </div>
                </div>

                <div class="movie-form-inline-group movie-form-inline-group-meta">
                  <div class="form-row">
                    <label for="director">Режиссёр:</label>
                    <textarea id="director" name="director" rows="2"></textarea>
                    <div class="field-hint">
                      По одному имени с новой строки.
                    </div>
                  </div>

                  <div class="form-row">
                    <label for="genresInput">Доп. жанры:</label>
                    <textarea id="genresInput" name="genresInput" rows="3"></textarea>
                    <div class="field-hint">
                      По одному жанру с новой строки. Базовый жанр «Ужасы» добавится автоматически.
                    </div>
                  </div>

                  <div class="form-row">
                    <label for="countriesInput">Страны:</label>
                    <textarea id="countriesInput" name="countriesInput" rows="3"></textarea>
                    <div class="field-hint">
                      По одной стране с новой строки.
                    </div>
                  </div>
                </div>

                <div class="movie-form-inline-group movie-form-inline-group-meta">
                  <div class="form-row">
                    <label for="productionInput">Производство:</label>
                    <textarea id="productionInput" name="productionInput" rows="3"></textarea>
                    <div class="field-hint">
                      По одному значению с новой строки.
                    </div>
                  </div>

                  <div class="form-row">
                    <label for="distributionInput">Дистрибуция:</label>
                    <textarea id="distributionInput" name="distributionInput" rows="3"></textarea>
                    <div class="field-hint">
                      По одному значению с новой строки.
                    </div>
                  </div>

                  <div class="form-row">
                    <label for="russianDistributionInput">Дистрибуция в России:</label>
                    <textarea id="russianDistributionInput" name="russianDistributionInput" rows="3"></textarea>
                    <div class="field-hint">
                      По одному значению с новой строки.
                    </div>
                  </div>
                </div>

                <div class="form-row">
                  <label for="posterFile">Постеры:</label>

                  <div class="file-input-wrapper">
                    <input type="file" id="posterFile" name="posterFile" accept="image/*" multiple>

                    <label for="posterFile" class="file-input-ui">
                      <span class="file-input-button">Выберите файлы</span>
                      <span class="file-input-name" id="posterFileName">Файлы не выбраны</span>
                    </label>
                  </div>

                  <div
                    id="moviePosterImagesList"
                    class="movie-poster-images-list"
                    aria-live="polite"
                  ></div>

                  <div class="field-hint">
                    Первый постер в списке станет основным. Порядок можно менять, лишние изображения удаляются из списка.
                  </div>
                  <label class="movie-poster-exemption">
                    <input type="checkbox" id="secondPosterNotRequired">
                    <span>Второй постер не требуется</span>
                  </label>
                </div>

                <div class="movie-form-inline-group movie-form-inline-group-links">
                  <div class="form-row">
                    <label for="kinopoiskUrl">Кинопоиск:</label>
                    <input
                      type="text"
                      id="kinopoiskUrl"
                      name="kinopoiskUrl"
                      inputmode="url"
                      autocomplete="off"
                      spellcheck="false"
                    >
                  </div>

                  <div class="form-row">
                    <label for="imdbUrl">IMDb:</label>
                    <input
                      type="text"
                      id="imdbUrl"
                      name="imdbUrl"
                      inputmode="url"
                      autocomplete="off"
                      spellcheck="false"
                    >
                  </div>

                  <div class="form-row">
                    <label for="letterboxdUrl">Letterboxd:</label>
                    <input
                      type="text"
                      id="letterboxdUrl"
                      name="letterboxdUrl"
                      inputmode="url"
                      autocomplete="off"
                      spellcheck="false"
                    >
                  </div>

                  <div class="form-row">
                    <label for="letterboxdShortUrl">Boxd.it:</label>
                    <input
                      type="text"
                      id="letterboxdShortUrl"
                      name="letterboxdShortUrl"
                      inputmode="url"
                      autocomplete="off"
                      spellcheck="false"
                    >
                  </div>

                  <div class="form-row">
                    <label for="rottentomatoesUrl">Rotten Tomatoes:</label>
                    <input
                      type="text"
                      id="rottentomatoesUrl"
                      name="rottentomatoesUrl"
                      inputmode="url"
                      autocomplete="off"
                      spellcheck="false"
                    >
                  </div>

                  <div class="form-row">
                    <label for="tmdbUrl">TMDB:</label>
                    <input
                      type="text"
                      id="tmdbUrl"
                      name="tmdbUrl"
                      inputmode="url"
                      autocomplete="off"
                      spellcheck="false"
                    >
                  </div>

                  <div class="form-row">
                    <label for="trailerUrl">Трейлер:</label>
                    <input
                      type="text"
                      id="trailerUrl"
                      name="trailerUrl"
                      inputmode="url"
                      autocomplete="off"
                      spellcheck="false"
                      placeholder="https://www.youtube.com/watch?v=VIDEO_ID"
                    >
                  </div>
                </div>

                <div class="form-actions">
                  <button type="submit" id="submitButton">Добавить фильм</button>
                  <button type="button" id="cancelEditButton" class="secondary-button form-mode-button">
                    Отмена редактирования
                  </button>
                </div>
              </form>

              <p id="formMessage" class="form-message"></p>
            </div>
          </div>
        `;
      }

      function mountSharedMovieModal() {
        const movieModalMount = document.getElementById('sharedMovieModalMount');

        if (!movieModalMount) {
          return;
        }

        movieModalMount.innerHTML = getSharedMovieModalHtml();
      }
    
      function getSharedFooterHtml() {
        return `
          <footer class="page-footer">
            <div class="page-footer-inner">
              <div class="footer-main">
                <div class="footer-slogan">
                  «ВЫБЕРИ, ЧТО СМОТРЕТЬ СЕГОДНЯ»
                </div>
    
                <picture class="site-wordmark">
                  <source media="(max-width: 480px)" srcset="/icons/horroreiro-wordmark.svg#footer-mobile" width="158" height="24">
                  <img src="/icons/horroreiro-wordmark.svg#footer-wide" width="176" height="27" alt="Хоррорейро">
                </picture>
    
                <div class="footer-author">
                  Хоррор-каталог от Grint_Talks, 2026
                </div>
              </div>
            </div>
          </footer>
        `;
      }
  
    function mountSharedFooter() {
      const footerMount = document.getElementById('sharedFooterMount');
  
      if (!footerMount) {
        return;
      }
  
      footerMount.innerHTML = getSharedFooterHtml();
    }
  
    window.SharedLayout = {
        mountSharedHeader,
        mountSharedAuthModal,
        mountSharedDisplayNameModal,
        mountSharedMovieModal,
        mountSharedFooter
      };
    })();
